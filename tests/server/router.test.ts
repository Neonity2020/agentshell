import { describe, expect, test } from 'bun:test'
import { createRouter } from '../../src/server/router'

describe('router', () => {
  test('matches a literal path and extracts parameters', async () => {
    const router = createRouter()
    router.add('GET', '/api/sessions/:id/events', () => new Response('ok'))
    const found = router.match('GET', '/api/sessions/20261230-084045-fda9e8/events')
    expect(found?.params).toEqual({ id: '20261230-084045-fda9e8' })
    expect(found).not.toBeNull()
    const res = await found?.handler(new Request('http://127.0.0.1/'), found.params)
    expect(res?.status).toBe(200)
  })

  test('decodes encoded characters in parameters', () => {
    const router = createRouter()
    router.add('POST', '/api/sessions/:id/approvals/:callId', () => new Response())
    const found = router.match('POST', '/api/sessions/a%20b/approvals/call_1')
    expect(found?.params).toEqual({ id: 'a b', callId: 'call_1' })
  })

  test('returns null for another method, a trailing slash, an unknown path or an empty parameter', () => {
    const router = createRouter()
    router.add('GET', '/api/sessions/:id', () => new Response())
    expect(router.match('POST', '/api/sessions/x')).toBeNull()
    expect(router.match('GET', '/api/sessions/x/')).toBeNull()
    expect(router.match('GET', '/api/sessions/')).toBeNull()
    expect(router.match('GET', '/api/nothing')).toBeNull()
  })

  test('treats regex characters in literal segments as literal', () => {
    const router = createRouter()
    router.add('GET', '/api/a.b+c', () => new Response('hit'))
    expect(router.match('GET', '/api/aXbYc')).toBeNull()
    expect(router.match('GET', '/api/a.b+c')).not.toBeNull()
  })
})
