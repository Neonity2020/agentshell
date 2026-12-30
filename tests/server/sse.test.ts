import { describe, expect, test } from 'bun:test'
import { encodeSse, sseHeaders, ssePing } from '../../src/server/sse'

describe('sse', () => {
  test('encodes an event with an id and JSON data', () => {
    expect(encodeSse({ id: 123, data: { seq: 123, type: 'text', delta: 'hi' } })).toBe(
      'id: 123\ndata: {"seq":123,"type":"text","delta":"hi"}\n\n',
    )
  })

  test('encodes string data as-is and omits the id line when there is none', () => {
    expect(encodeSse({ data: 'plain' })).toBe('data: plain\n\n')
  })

  test('splits multi-line string data over several data lines', () => {
    expect(encodeSse({ id: 1, data: 'a\nb\n' })).toBe('id: 1\ndata: a\ndata: b\ndata: \n\n')
  })

  test('the ping is a comment frame', () => {
    expect(ssePing()).toBe(': ping\n\n')
  })

  test('the headers disable caching and proxy buffering', () => {
    const headers = sseHeaders()
    expect(headers.get('content-type')).toBe('text/event-stream; charset=utf-8')
    expect(headers.get('cache-control')).toBe('no-store')
    expect(headers.get('x-accel-buffering')).toBe('no')
  })
})
