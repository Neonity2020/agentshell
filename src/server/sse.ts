import type { SessionController } from './controller'
export const PING_MS = 15_000

export interface SseFrame {
  id?: number
  data: unknown
}

/** One frame in the wire format of Spec §9.3: an `id:` line, one or more `data:` lines, then a blank line. */
export function encodeSse(frame: SseFrame): string {
  const payload = typeof frame.data === 'string' ? frame.data : JSON.stringify(frame.data)
  const lines = payload.split('\n').map((line) => `data: ${line}`)
  const head = frame.id === undefined ? [] : [`id: ${frame.id}`]
  return `${[...head, ...lines].join('\n')}\n\n`
}

/** A comment frame: keeps proxies from closing an idle event stream and is ignored by the client. */
export function ssePing(): string {
  return ': ping\n\n'
}

export function sseHeaders(): Headers {
  return new Headers({
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-store',
    connection: 'close',
    'x-accel-buffering': 'no',
  })
}

export async function eventStream(req: Request, session: SessionController, after: number) {
  const cancel = new AbortController()
  const signal = AbortSignal.any([req.signal, cancel.signal])
  const events = session.events(after, signal)
  // A stale snapshot must fail with 409 before the response headers are committed.
  const first = await events.next()
  const encoder = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let timer: ReturnType<typeof setTimeout> | undefined
      function push(data: string) {
        clearTimeout(timer)
        if (signal.aborted) return
        controller.enqueue(encoder.encode(data))
        timer = setTimeout(() => push(ssePing()), PING_MS)
      }
      try {
        let next = first
        while (!next.done && !signal.aborted) {
          push(encodeSse({ id: next.value.seq, data: next.value }))
          next = await events.next()
        }
        if (!cancel.signal.aborted) controller.close()
      } finally {
        clearTimeout(timer)
        await events.return(undefined)
      }
    },
    cancel() {
      cancel.abort()
    },
  })
  return new Response(stream, { headers: sseHeaders() })
}
