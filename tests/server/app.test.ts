import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import pkg from '../../package.json'
import { type App, createApp } from '../../src/server/app'
import { createStaticHandler } from '../../src/server/static'
import type { ErrorBody } from '../../src/shared/protocol'

const TOKEN = crypto.randomUUID()
const PORT = 45671
const BEARER = { authorization: `Bearer ${TOKEN}` }

function makeApp(staticDir: string | null = null, bind = true): App {
  const app = createApp({
    home: tmp,
    token: TOKEN,
    version: pkg.version,
    extraOrigins: ['http://localhost:5173'],
    staticDir,
  })
  if (bind) app.setPort(PORT)
  return app
}

function call(app: App, path: string, init: RequestInit = {}, headers: Record<string, string> = {}) {
  return app.fetch(
    new Request(`http://127.0.0.1:${PORT}${path}`, {
      ...init,
      headers: new Headers({ host: `127.0.0.1:${PORT}`, ...headers }),
    }),
  )
}

async function body(res: Response): Promise<ErrorBody> {
  return (await res.json()) as ErrorBody
}

let tmp = ''
beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), 'agentshell-test-'))
})
afterEach(async () => {
  await rm(tmp, { recursive: true, force: true })
})

describe('api gate', () => {
  test('ping answers without a token and reveals only the version', async () => {
    const res = await call(makeApp(), '/api/ping')
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('application/json; charset=utf-8')
    expect(await res.json()).toEqual({ ok: true, version: pkg.version })
  })

  test('every other api path refuses a missing or wrong token', async () => {
    const app = makeApp()
    const missing = await call(app, '/api/sessions')
    expect(missing.status).toBe(401)
    expect((await body(missing)).error.code).toBe('unauthorized')
    const wrong = await call(app, '/api/sessions', {}, { authorization: 'Bearer nope' })
    expect(wrong.status).toBe(401)
    const scheme = await call(app, '/api/sessions', {}, { authorization: TOKEN })
    expect(scheme.status).toBe(401)
  })

  test('an unknown api route is 404 in the error shape', async () => {
    const res = await call(makeApp(), '/api/nothing', {}, BEARER)
    expect(res.status).toBe(404)
    expect((await body(res)).error.code).toBe('not_found')
  })

  test('a wrong method on a known route is 404', async () => {
    const res = await call(
      makeApp(),
      '/api/ping',
      { method: 'POST' },
      { ...BEARER, origin: `http://127.0.0.1:${PORT}` },
    )
    expect(res.status).toBe(404)
  })

  test('the token check never answers differently for a token of another length', async () => {
    const app = makeApp()
    const short = await call(app, '/api/sessions', {}, { authorization: 'Bearer x' })
    const sameLength = await call(app, '/api/sessions', {}, { authorization: `Bearer ${'a'.repeat(TOKEN.length)}` })
    expect(await short.text()).toBe(await sameLength.text())
  })
})

describe('host and origin checks', () => {
  test('a Host header naming another machine is refused, even with the token', async () => {
    const res = await call(makeApp(), '/api/ping', {}, { host: 'evil.example:45671', ...BEARER })
    expect(res.status).toBe(403)
    expect((await body(res)).error.code).toBe('forbidden')
  })

  test('localhost is accepted as a Host', async () => {
    const res = await call(makeApp(), '/api/ping', {}, { host: `localhost:${PORT}` })
    expect(res.status).toBe(200)
  })

  test('before the port is bound every request is refused', async () => {
    const res = await call(makeApp(null, false), '/api/ping')
    expect(res.status).toBe(403)
  })

  test('a state-changing request from a foreign Origin is refused', async () => {
    const res = await call(
      makeApp(),
      '/api/sessions',
      { method: 'POST', body: '{}' },
      { ...BEARER, origin: 'https://evil.example' },
    )
    expect(res.status).toBe(403)
  })

  test('the server origin, an extra origin and no Origin at all are accepted', async () => {
    const app = makeApp()
    for (const headers of [
      { ...BEARER, origin: `http://127.0.0.1:${PORT}` },
      { ...BEARER, origin: 'http://localhost:5173' },
      BEARER,
    ]) {
      const res = await call(app, '/api/unknown', { method: 'POST', body: '{}' }, headers)
      expect(res.status).toBe(404)
    }
  })

  test('GET requests are not subject to the Origin check', async () => {
    const res = await call(makeApp(), '/api/ping', {}, { origin: 'https://evil.example' })
    expect(res.status).toBe(200)
  })
})

describe('static files', () => {
  test('a packaged server keeps the whole SPA when the app moves, including unvisited routes', async () => {
    const web = join(tmp, 'web')
    await mkdir(join(web, 'assets'), { recursive: true })
    await writeFile(join(web, 'index.html'), '<title>Original</title>')
    await writeFile(join(web, 'assets', 'lazy.js'), 'export default 42')
    const serve = createStaticHandler(web, ['index.html', 'assets/lazy.js'])
    await rename(web, join(tmp, 'moved'))
    await mkdir(web)
    await writeFile(join(web, 'index.html'), 'replacement')
    await writeFile(join(web, 'extra.txt'), 'new file')

    for (const route of ['/', '/settings']) {
      const response = await serve(route)
      expect(response.headers.get('content-type')).toContain('text/html')
      expect(response.headers.get('cache-control')).toBe('no-store')
      expect(await response.text()).toBe('<title>Original</title>')
    }
    const asset = await serve('/assets/lazy.js')
    expect(asset.headers.get('content-type')).toContain('javascript')
    expect(asset.headers.get('cache-control')).toContain('immutable')
    expect(await asset.text()).toBe('export default 42')
    expect((await serve('/extra.txt')).status).toBe(404)
  })

  test('serves index.html at / and as the fallback for client routes, never stored', async () => {
    await mkdir(join(tmp, 'assets'))
    await writeFile(join(tmp, 'index.html'), '<!doctype html><title>shell</title>')
    const app = makeApp(tmp)
    for (const path of ['/', '/index.html', '/s/20261230-084045-fda9e8', '/settings']) {
      const res = await call(app, path)
      expect(res.status).toBe(200)
      expect(await res.text()).toContain('<title>shell</title>')
      expect(res.headers.get('cache-control')).toBe('no-store')
    }
  })

  test('other files in the web root are revalidated, not stored', async () => {
    await writeFile(join(tmp, 'favicon.svg'), '<svg/>')
    const res = await call(makeApp(tmp), '/favicon.svg')
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-cache')
  })

  test('hashed assets are cached forever, missing files are 404', async () => {
    await mkdir(join(tmp, 'assets'))
    await writeFile(join(tmp, 'assets', 'app-abc123.js'), 'console.log(1)')
    const app = makeApp(tmp)
    const asset = await call(app, '/assets/app-abc123.js')
    expect(asset.status).toBe(200)
    expect(asset.headers.get('cache-control')).toBe('public, max-age=31536000, immutable')
    expect(asset.headers.get('x-content-type-options')).toBe('nosniff')
    expect((await call(app, '/assets/missing.js')).status).toBe(404)
  })

  test('encoded traversal never leaves the web root', async () => {
    await writeFile(join(tmp, 'index.html'), 'shell')
    const app = makeApp(tmp)
    expect((await call(app, '/..%2F..%2Fpackage.json')).status).toBe(403)
    expect((await call(app, '/%00')).status).toBe(400)
    const outside = await app.fetch(new Request('http://127.0.0.1:45671/', { headers: { host: '127.0.0.1:45671' } }))
    expect(await outside.text()).toBe('shell')
  })

  test('without a web root nothing is served', async () => {
    expect((await call(makeApp(null), '/')).status).toBe(404)
  })
})
