import { afterEach, expect, mock, spyOn, test } from 'bun:test'
import { setToken } from '../../src/lib/api'
import { parseSse, watchSession } from '../../src/lib/stream'
import type { WireEvent } from '../../src/shared/protocol'
import { snapshot, state, web } from './fixture'

afterEach(() => {
  mock.restore()
  setToken(null)
})

test('SSE handles split UTF-8, comments, multiline payloads, CRLF, multiple frames and truncated EOF', async () => {
  const bytes = new TextEncoder().encode(
    ': ping\r\n\r\nid: 1\r\ndata: {"seq":1,"at":1,\r\ndata:"type":"text","delta":"中🌈"}\r\n\r\n' +
      'id:2\ndata:{"seq":2,"at":2,"type":"block_end"}\n\ndata: {"seq":3',
  )
  for (const size of [1, 3, bytes.length]) {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let i = 0; i < bytes.length; i += size) controller.enqueue(bytes.slice(i, i + size))
        controller.close()
      },
    })
    expect(await Array.fromAsync(parseSse(stream))).toEqual([
      { type: 'text', seq: 1, at: 1, delta: '中🌈' },
      { type: 'block_end', at: 2, seq: 2 },
    ])
  }
})

test('malformed frames never reach the reducer', async () => {
  for (const payload of [
    'id: 1\ndata: {"seq":2,"at":1,"type":"deleted"}',
    'data: {"seq":2,"at":1,"type":"text","delta":42}',
    'data: {"seq":2,"at":1,"type":"unexpected"}',
    'data: {',
  ]) {
    await expect(Array.fromAsync(parseSse(new Blob([`${payload}\n\n`]).stream()))).rejects.toThrow()
  }
})

function sse(...events: WireEvent[]) {
  return new Response(events.map((event) => `id: ${event.seq}\ndata: ${JSON.stringify(event)}\n\n`).join(''), {
    headers: { 'content-type': 'text/event-stream' },
  })
}

const hello = { type: 'hello', resumed: true, seq: 8, at: 1, state } satisfies WireEvent
function run(responses: (Response | Error)[]) {
  const abort = new AbortController()
  const events: WireEvent[] = []
  const statuses: string[] = []
  const resets: number[] = []
  const delays: number[] = []
  const paths: string[] = []
  const token = crypto.randomUUID()
  setToken(token)
  const auth: boolean[] = []
  spyOn(web, 'fetch').mockImplementation(async (url, init) => {
    paths.push(String(url).split('?').at(-1) ?? '')
    const headers = new Headers(init?.headers)
    auth.push(
      headers.get('authorization') === `Bearer ${token}` &&
        (!String(url).includes('/events') || headers.get('accept') === 'text/event-stream'),
    )
    const response = responses.shift()
    if (!response) {
      abort.abort()
      throw new Error('Script exhausted')
    }
    if (response instanceof Error) throw response
    return response
  })
  const done = watchSession(
    {
      sessionId: state.id,
      signal: abort.signal,
      onReset: (open) => resets.push(open.seq),
      onEvent: (event) => events.push(event),
      onStatus: (status) => statuses.push(status),
    },
    async (ms) => {
      delays.push(ms)
      if (!responses.length) abort.abort()
    },
  )
  return { done, events, statuses, resets, delays, paths, auth }
}

test('reconnect during replay uses the last applied seq, never the larger hello seq', async () => {
  const flow = run([
    Response.json(snapshot),
    sse(hello, { type: 'text', seq: 6, delta: 'a', at: 1 }),
    sse(
      hello,
      { type: 'text', seq: 7, delta: 'b', at: 2 },
      { type: 'block_end', seq: 8, at: 3 },
      { type: 'deleted', seq: 9, at: 4 },
    ),
  ])
  await flow.done
  expect(flow.paths).toEqual(['history=recent', 'after=5', 'after=6'])
  expect(flow.events.map((e) => e.seq)).toEqual([8, 6, 8, 7, 8, 9])
  expect(flow.events[1]).toMatchObject({ replay: true, delta: 'a' })
  expect(flow.events[3]).toMatchObject({ replay: true, delta: 'b' })
  expect(flow.statuses).toEqual(['connecting', 'live', 'reconnecting', 'live', 'closed'])
  expect(flow.auth).toEqual([true, true, true])
  expect(flow.delays).toEqual([500])
})

test('history_changed reopens and snapshot fallback can roll back the cursor', async () => {
  const flow = run([
    Response.json(snapshot),
    Response.json({ error: { code: 'history_changed', message: 'Reload' } }, { status: 409 }),
    Response.json({ ...snapshot, seq: 50 }),
    sse(
      { ...hello, resumed: false, seq: 2, snapshot: { ...snapshot, seq: 2 } },
      { type: 'text', seq: 3, delta: 'ok', at: 3 },
    ),
    sse({ ...hello, seq: 3 }, { type: 'deleted', seq: 4, at: 4 }),
  ])
  await flow.done
  expect(flow.paths).toEqual(['history=recent', 'after=5', 'history=recent', 'after=50', 'after=3'])
  expect(flow.resets).toEqual([5, 50, 2])
  expect(flow.events.map((e) => e.type)).toEqual(['text', 'hello', 'deleted'])
})

test('network failures and HTTP 5xx back off to 10 seconds, reset on live, close on abort', async () => {
  const flow = run([
    new TypeError('offline'),
    Response.json(snapshot),
    ...Array.from({ length: 6 }, () => new Response(null, { status: 503 })),
    sse(hello),
  ])
  await flow.done
  expect(flow.delays).toEqual([500, 1000, 2000, 4000, 8000, 10000, 10000, 500])
  expect(flow.statuses.at(-1)).toBe('closed')
})

test('gap and invalid snapshot reconnect without skipping data, permanent errors stop retrying', async () => {
  const flow = run([
    Response.json(snapshot),
    sse(hello, { type: 'text', seq: 7, at: 2, delta: 'gap' }),
    sse({ ...hello, resumed: false, snapshot }),
    Response.json({ error: { code: 'unauthorized', message: 'Denied' } }, { status: 401 }),
  ])
  await expect(flow.done).rejects.toMatchObject({ code: 'unauthorized' })
  expect(flow.paths).toEqual(['history=recent', 'after=5', 'after=5', 'after=5'])
  expect(flow.resets).toEqual([5])
  expect(flow.events.map((e) => e.type)).toEqual(['hello'])
  expect(flow.statuses.at(-1)).toBe('closed')
})
