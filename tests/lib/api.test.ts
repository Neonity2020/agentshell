import { afterEach, expect, mock, spyOn, test } from 'bun:test'
import { apiFetch, getToken, post, setToken } from '../../src/lib/api'
import { okSchema } from '../../src/shared/protocol'
import { web } from './fixture'

afterEach(() => {
  setToken(null)
  mock.restore()
})

test('JSON requests carry the bearer only in the header and preserve cancellation', async () => {
  setToken(crypto.randomUUID())
  const signal = new AbortController().signal
  const request = spyOn(web, 'fetch').mockImplementation(async (url, init) => {
    expect(String(url)).toBe('/api/sessions')
    const headers = new Headers(init?.headers)
    expect(headers.get('authorization') === `Bearer ${getToken()}`).toBe(true)
    if (init?.method === 'POST') {
      expect(headers.get('content-type')).toBe('application/json')
      expect(init.body).toBe('{"text":"hi"}')
    } else {
      expect(init?.signal).toBe(signal)
      expect(headers.has('content-type')).toBe(false)
    }
    return Response.json({ ok: true })
  })
  await apiFetch('/api/sessions', okSchema, { signal })
  await post('/api/sessions', okSchema, { text: 'hi' })
  expect(request).toHaveBeenCalledTimes(2)
})

test('normalizes structured and proxy errors without echoing malformed responses', async () => {
  spyOn(web, 'fetch')
    .mockResolvedValueOnce(Response.json({ error: { code: 'forbidden', message: 'Denied' } }, { status: 403 }))
    .mockResolvedValueOnce(new Response('proxy error', { status: 502 }))
    .mockResolvedValueOnce(Response.json({ wrong: true }))
  const request = () => apiFetch('/api/example', okSchema)
  await expect(request()).rejects.toMatchObject({ status: 403, code: 'forbidden', message: 'Denied' })
  await expect(request()).rejects.toMatchObject({
    status: 502,
    code: 'internal',
    message: 'Request failed (HTTP 502).',
  })
  await expect(request()).rejects.toMatchObject({ status: 200, message: 'Invalid server response.' })
})
