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
