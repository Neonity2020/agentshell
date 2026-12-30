import { type SessionOpen, sessionOpenSchema, type WireEvent, wireEventSchema } from '../shared/protocol'
import { ApiError, apiFetch, apiRequest } from './api'
import type { UiState } from './reducer'

export interface StreamOptions {
  sessionId: string
  after: number
  onEvent(ev: WireEvent): void
  onStatus(s: UiState['connection']): void
  signal: AbortSignal
}

export async function* parseSse(body: ReadableStream<Uint8Array>) {
  const decoder = new TextDecoder()
  let buffer = ''
  let id: string | undefined
  let data: string[] = []
  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true })
    let end = buffer.indexOf('\n')
    while (end >= 0) {
      const line = buffer.slice(0, end).replace(/\r$/, '')
      buffer = buffer.slice(end + 1)
      if (!line) {
        if (data.length) {
          const event = wireEventSchema.parse(JSON.parse(data.join('\n')))
          if (id !== undefined && id !== String(event.seq)) throw new Error('Inconsistent event ID.')
          yield event
        }
        id = undefined
        data = []
      } else if (line.startsWith('id:')) id = line.slice(3).trim()
      else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''))
      end = buffer.indexOf('\n')
    }
  }
  // EOF in the middle of a frame leaves the cursor on the previous complete event.
}

function delay(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(finish, ms)
    function finish() {
      clearTimeout(timer)
      signal.removeEventListener('abort', finish)
      resolve()
    }
    if (signal.aborted) finish()
    else signal.addEventListener('abort', finish, { once: true })
  })
}

async function streamSession({ sessionId, after, onEvent, onStatus, signal }: StreamOptions) {
  const res = await apiRequest(`/api/sessions/${encodeURIComponent(sessionId)}/events?after=${after}`, {
    signal,
    headers: { accept: 'text/event-stream' },
  })
  if (!res.body || !res.headers.get('content-type')?.startsWith('text/event-stream')) throw new Error('Missing stream.')
  let helloSeq: number | undefined
  for await (const event of parseSse(res.body)) {
    if (signal.aborted) return
    if (event.type === 'hello') {
      if (helloSeq !== undefined || event.state.id !== sessionId) throw new Error('Invalid greeting.')
      if (!event.resumed) {
        const snapshot = event.snapshot
        if (
          !snapshot ||
          snapshot.seq !== event.seq ||
          snapshot.state.id !== sessionId ||
          snapshot.session.id !== sessionId
        )
          throw new Error('Inconsistent snapshot.')
        after = snapshot.seq
      }
      helloSeq = event.seq
      onEvent(event)
      onStatus('live')
    } else {
      if (helloSeq === undefined || event.seq !== after + 1) throw new Error('Missing event.')
      onEvent(event.seq <= helloSeq && event.type === 'text' ? { ...event, replay: true } : event)
      after = event.seq
      if (event.type === 'deleted') return
    }
  }
}

type WatchOptions = Omit<StreamOptions, 'after'> & { onReset(snapshot: SessionOpen): void }

export async function watchSession(options: WatchOptions, sleep = delay) {
  const { sessionId, onEvent, onStatus, onReset, signal } = options
  const path = `/api/sessions/${encodeURIComponent(sessionId)}`
  let lastSeq: number | undefined
  let backoff = 500
  onStatus('connecting')
  try {
    while (!signal.aborted) {
      const connection = new AbortController()
      const current = AbortSignal.any([signal, connection.signal])
      const open = () => apiFetch(`${path}?history=recent`, sessionOpenSchema, { signal: current })
      async function checkPosition() {
        if (document.visibilityState !== 'visible' || lastSeq === undefined) return
        try {
          const snapshot = await open()
          if (snapshot.seq > lastSeq) connection.abort()
        } catch {
          // Reconnect through the normal path so HTTP errors and network loss have the same handling.
          connection.abort()
        }
      }
      if (typeof document !== 'undefined')
        document.addEventListener('visibilitychange', checkPosition, { signal: current })
      try {
        if (lastSeq === undefined) {
          const snapshot = await open()
          if (current.aborted) continue
          if (snapshot.state.id !== sessionId || snapshot.session.id !== sessionId) throw new Error('Wrong session.')
          onReset(snapshot)
          lastSeq = snapshot.seq
        }
        let deleted = false
        await streamSession({
          sessionId,
          after: lastSeq,
          signal: current,
          onStatus(status) {
            backoff = 500
            onStatus(status)
          },
          onEvent(event) {
            if (event.type === 'hello' && !event.resumed && event.snapshot) onReset(event.snapshot)
            else onEvent(event)
            // A resumed hello includes replay frames we haven't applied yet.
            if (event.type !== 'hello' || !event.resumed) lastSeq = event.seq
            if (event.type === 'deleted') deleted = true
          },
        })
        if (deleted) return
      } catch (error) {
        if (signal.aborted) return
        if (current.aborted) continue
        if (error instanceof ApiError && error.status < 500) {
          if (error.code !== 'history_changed') throw error
          lastSeq = undefined
        }
      } finally {
        connection.abort()
      }
      if (signal.aborted) return
      onStatus('reconnecting')
      await sleep(backoff, signal)
      backoff = Math.min(10000, backoff * 2)
    }
  } finally {
    onStatus('closed')
  }
}
