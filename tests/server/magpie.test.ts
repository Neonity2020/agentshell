import { expect, spyOn, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createApp } from '../../src/server/app'
import { SettingsStore } from '../../src/server/settings'
import { magpieRouteResponseSchema, magpieStatusSchema, settingsSchema } from '../../src/shared/protocol'
import { fixture } from '../agent/fixture'
import { web } from '../lib/fixture'

let nextPort = 45300

function isolateEnv(f: { root: string }) {
  const keys = ['MAGPIE_BASE_URL', 'MAGPIE_API_KEY', 'MAGPIE_TEST_KEY', 'XDG_CONFIG_HOME']
  const previous = keys.map((key) => [key, process.env[key]] as const)
  for (const key of ['MAGPIE_BASE_URL', 'MAGPIE_API_KEY', 'MAGPIE_TEST_KEY']) delete process.env[key]
  process.env.XDG_CONFIG_HOME = join(f.root, 'xdg')
  return () => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}

function serve(f: ReturnType<typeof fixture>, options: { provider?: boolean } = {}) {
  const token = crypto.randomUUID()
  const app = createApp({
    home: f.home,
    ...(options.provider ? { provider: f.provider } : {}),
    token,
    version: 'test',
    staticDir: null,
    extraOrigins: [],
  })
  const port = nextPort++
  app.setPort(port)
  const host = `127.0.0.1:${port}`
  const request = (
    method: string,
    path: string,
    body?: unknown,
    init: { auth?: boolean; signal?: AbortSignal } = {},
  ) => {
    const headers: Record<string, string> = { host }
    if (init.auth !== false) headers.authorization = `Bearer ${token}`
    if (body !== undefined) headers['content-type'] = 'application/json'
    return app.fetch(
      new Request(`http://${host}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: init.signal,
      }),
    )
  }
  return {
    token,
    request,
    get: (path: string, init?: { auth?: boolean; signal?: AbortSignal }) => request('GET', path, undefined, init),
    post: (path: string, body: unknown = {}, init?: { auth?: boolean }) => request('POST', path, body, init),
    put: (path: string, body: unknown) => request('PUT', path, body),
    async [Symbol.asyncDispose]() {
      await app.close()
    },
  }
}

test('Magpie settings endpoints default to loopback and validate configuration', async () => {
  using f = fixture()
  const restore = isolateEnv(f)
  const fetchSpy = spyOn(web, 'fetch').mockImplementation(async () => {
    throw new Error('Unexpected network access.')
  })
  try {
    await using api = serve(f)
    expect((await api.get('/api/settings/magpie', { auth: false })).status).toBe(401)
    expect((await api.post('/api/settings/magpie/refresh', {}, { auth: false })).status).toBe(401)
    const initial = magpieStatusSchema.parse(await (await api.get('/api/settings/magpie')).json())
    expect(initial).toEqual({
      baseURL: 'http://127.0.0.1:3425',
      compatible: 'anthropic',
      auth: 'local',
      models: [],
    })
    for (const body of [
      { providers: { magpie: { modelId: 'x' } } },
      { providers: { magpie: { baseURL: 'https://shared.invalid/messages', compatible: 'anthropic' } } },
      { providers: { magpie: { baseURL: 'https://shared.invalid/v1', compatible: 'anthropic', apiKey: 'leak' } } },
      { providers: { magpie: { compatible: 'unsupported' } } },
    ]) {
      expect((await api.put('/api/settings', body)).status).toBe(400)
    }
    const updated = await api.put('/api/settings', {
      providers: {
        magpie: { baseURL: 'https://shared.invalid/v1/', compatible: 'openai-responses', apiKeyEnv: 'MAGPIE_TEST_KEY' },
      },
    })
    expect(updated.status).toBe(200)
    const settings = settingsSchema.parse(await updated.json())
    expect(settings.providers.magpie).toEqual({
      baseURL: 'https://shared.invalid/v1/',
      compatible: 'openai-responses',
      apiKeyEnv: 'MAGPIE_TEST_KEY',
    })
    expect(settings.credentials?.magpie).toBeUndefined()
    const remote = magpieStatusSchema.parse(await (await api.get('/api/settings/magpie')).json())
    expect(remote).toEqual({
      baseURL: 'https://shared.invalid',
      compatible: 'openai-responses',
      auth: 'missing',
      models: [],
    })
    process.env.MAGPIE_TEST_KEY = 'env-secret'
    expect(magpieStatusSchema.parse(await (await api.get('/api/settings/magpie')).json()).auth).toBe('env')
    expect(settingsSchema.parse(await (await api.get('/api/settings')).json()).credentials?.magpie).toBe('env')
    const saved = await api.post('/api/settings/credentials', { provider: 'magpie', apiKey: 'file-secret' })
    expect(saved.status).toBe(200)
    const savedText = await saved.text()
    expect(savedText).not.toContain('file-secret')
    expect(JSON.parse(savedText).credentials.magpie).toBe('env')
    delete process.env.MAGPIE_TEST_KEY
    expect(magpieStatusSchema.parse(await (await api.get('/api/settings/magpie')).json()).auth).toBe('file')
    expect(settingsSchema.parse(await (await api.get('/api/settings')).json()).credentials?.magpie).toBe('file')
    const removed = await api.post('/api/settings/credentials', { provider: 'magpie', apiKey: null })
    expect(removed.status).toBe(200)
    expect(magpieStatusSchema.parse(await (await api.get('/api/settings/magpie')).json()).auth).toBe('missing')
    expect(fetchSpy).not.toHaveBeenCalled()
  } finally {
    fetchSpy.mockRestore()
    restore()
  }
})

test('refreshing Magpie caches catalog models and never saves configuration or leaks keys', async () => {
  using f = fixture()
  const restore = isolateEnv(f)
  const secret = crypto.randomUUID()
  const calls: { url: string; headers: Headers; redirect?: string }[] = []
  let handler: (url: string) => Response | Promise<Response> = (url) =>
    url.endsWith('/api/hello')
      ? Response.json({ name: 'magpie', version: '2.0.0' })
      : Response.json({
          data: [
            { id: 'auto/team', display_name: 'Team', context_window: 128000, unknown: true },
            { id: 'vendor/model' },
          ],
        })
  const fetchSpy = spyOn(web, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input)
    calls.push({ url, headers: new Headers(init?.headers), redirect: init?.redirect })
    return handler(url)
  })
  try {
    await using api = serve(f)
    const configFile = join(f.home, 'config.json')
    const authFile = join(f.home, 'auth.json')
    expect(
      (
        await api.put('/api/settings', {
          providers: { magpie: { baseURL: 'https://remote.invalid/v1/', compatible: 'openai' } },
        })
      ).status,
    ).toBe(200)
    expect((await api.post('/api/settings/credentials', { provider: 'magpie', apiKey: secret })).status).toBe(200)
    const originalConfig = readFileSync(configFile, 'utf8')
    calls.length = 0
    const refreshed = await api.post('/api/settings/magpie/refresh', {})
    expect(refreshed.status).toBe(200)
    const status = magpieStatusSchema.parse(await refreshed.json())
    expect(status).toMatchObject({
      baseURL: 'https://remote.invalid',
      compatible: 'openai',
      auth: 'file',
      reachable: true,
      version: '2.0.0',
      models: [
        { id: 'auto/team', displayName: 'Team', contextWindow: 128000, routeGroup: true },
        { id: 'vendor/model', routeGroup: false },
      ],
    })
    expect(typeof status.checkedAt).toBe('number')
    expect(calls.map((call) => call.url).sort()).toEqual([
      'https://remote.invalid/api/hello',
      'https://remote.invalid/v1/models',
    ])
    const modelsCall = calls.find((call) => call.url.endsWith('/v1/models'))
    expect(modelsCall?.headers.get('authorization')).toBe(`Bearer ${secret}`)
    expect(modelsCall?.redirect).toBe('error')
    expect(readFileSync(configFile, 'utf8')).toBe(originalConfig)
    expect(JSON.parse(readFileSync(authFile, 'utf8'))).toEqual({ magpie: secret })
    const settings = settingsSchema.parse(await (await api.get('/api/settings')).json())
    expect(settings.models).toContainEqual({ provider: 'magpie', id: 'auto/team', contextWindow: 128000 })
    expect(settings.models).toContainEqual({ provider: 'magpie', id: 'vendor/model' })
    expect(JSON.stringify(settings)).not.toContain(secret)
    expect(calls).toHaveLength(2)
    expect((await api.post('/api/settings/magpie/refresh', { extra: true })).status).toBe(400)

    handler = (url) =>
      url.endsWith('/api/hello')
        ? new Response('', { status: 404 })
        : Response.json({ error: `fail ${secret}` }, { status: 502 })
    const failedRes = await api.post('/api/settings/magpie/refresh', {})
    expect(failedRes.status).toBe(200)
    const failedText = await failedRes.text()
    expect(failedText).not.toContain(secret)
    const failed = magpieStatusSchema.parse(JSON.parse(failedText))
    expect(failed).toMatchObject({
      reachable: false,
      models: [],
      error: 'The Magpie gateway answered HTTP 502.',
    })
    expect('version' in failed).toBe(false)
    expect(
      settingsSchema
        .parse(await (await api.get('/api/settings')).json())
        .models.filter((model) => model.provider === 'magpie'),
    ).toEqual([])
    expect(readFileSync(configFile, 'utf8')).toBe(originalConfig)

    await api.post('/api/settings/credentials', { provider: 'magpie', apiKey: null })
    calls.length = 0
    const missing = magpieStatusSchema.parse(await (await api.post('/api/settings/magpie/refresh', {})).json())
    expect(missing).toMatchObject({ auth: 'missing', reachable: false, models: [] })
    expect(missing.error).toMatch(/API key/)
    expect(calls).toHaveLength(0)
  } finally {
    fetchSpy.mockRestore()
    restore()
  }
})

test('session Magpie route proxies normalized responses and hides gateway failures', async () => {
  using f = fixture()
  const restore = isolateEnv(f)
  const secret = crypto.randomUUID()
  const calls: { url: string; headers: Headers; redirect?: string }[] = []
  let response: (url: string, init?: RequestInit) => Response | Promise<Response> = () =>
    Response.json({ route: null, seq: 0, session: 'x' })
  const fetchSpy = spyOn(web, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input)
    calls.push({ url, headers: new Headers(init?.headers), redirect: init?.redirect })
    return response(url, init)
  })
  try {
    await using api = serve(f, { provider: true })
    const created = await api.post('/api/sessions', { cwd: f.cwd, model: f.input.model })
    expect(created.status).toBe(201)
    const { session } = JSON.parse(await created.text())
    const path = `/api/sessions/${session.id}/magpie/route`
    expect((await api.get(path, { auth: false })).status).toBe(401)
    for (const bad of ['?after=-1', '?after=1.5', '?after=abc', '?wait=61', '?wait=-1', '?wait=abc', '?extra=1']) {
      expect((await api.get(path + bad)).status).toBe(400)
    }
    expect((await api.get('/api/sessions/20990101-000000-abcdef/magpie/route')).status).toBe(404)

    await api.put('/api/settings', {
      providers: { magpie: { baseURL: 'https://remote.invalid/v1/', compatible: 'anthropic' } },
    })
    await api.post('/api/settings/credentials', { provider: 'magpie', apiKey: secret })
    response = () =>
      Response.json({
        route: {
          asked: 'auto/team',
          group: 'auto/team',
          rule: { name: 'fast', pick: 'high' },
          model: 'a/b',
          effort: 'high',
          done: true,
          status: 'ok',
          served: 'a/b',
          unknown: 1,
          tries: [
            { model: 'x/y', account: 'acct', status: 'failed', fail: { reason: 'rate_limited' }, unknown: 2 },
            { model: 'a/b' },
          ],
        },
        seq: 9,
        session: 'ignored',
        extra: true,
      })
    calls.length = 0
    const okRes = await api.get(`${path}?after=4&wait=2`)
    expect(okRes.status).toBe(200)
    const text = await okRes.text()
    expect(text).not.toContain(secret)
    expect(magpieRouteResponseSchema.parse(JSON.parse(text))).toEqual({
      route: {
        asked: 'auto/team',
        group: 'auto/team',
        rule: 'fast',
        pick: 'high',
        model: 'a/b',
        effort: 'high',
        done: true,
        status: 'ok',
        served: 'a/b',
        tries: [{ model: 'x/y', account: 'acct', status: 'failed', fail: 'rate_limited' }, { model: 'a/b' }],
      },
      seq: 9,
      session: session.id,
    })
    expect(calls).toHaveLength(1)
    const call = calls[0]
    expect(call?.url).toBe(`https://remote.invalid/v1/magpie/route?session=${session.id}&after=4&wait=2`)
    expect(call?.headers.get('x-api-key')).toBe(secret)
    expect(call?.headers.get('authorization')).toBeNull()
    expect(call?.redirect).toBe('error')

    for (const handler of [
      () => Response.json({ error: `bad ${secret}` }, { status: 500 }),
      () => new Response('not json', { status: 200 }),
      () => Response.json({ route: 'invalid', seq: 1 }),
      () => {
        throw new Error(`offline ${secret}`)
      },
    ]) {
      response = handler
      const res = await api.get(path)
      expect(res.status).toBe(200)
      const body = await res.text()
      expect(body).not.toContain(secret)
      expect(magpieRouteResponseSchema.parse(JSON.parse(body))).toEqual({
        route: null,
        seq: 0,
        session: session.id,
      })
    }

    response = (_url, init) => {
      expect(init?.signal?.aborted).toBe(true)
      throw new Error('aborted')
    }
    const aborted = new AbortController()
    aborted.abort()
    const abortRes = await api.get(`${path}?wait=1`, { signal: aborted.signal })
    expect(abortRes.status).toBe(200)
    expect(magpieRouteResponseSchema.parse(await abortRes.json())).toEqual({
      route: null,
      seq: 0,
      session: session.id,
    })

    await api.post('/api/settings/credentials', { provider: 'magpie', apiKey: null })
    calls.length = 0
    response = () => {
      throw new Error('must not be called')
    }
    const missing = await api.get(path)
    expect(magpieRouteResponseSchema.parse(await missing.json())).toEqual({
      route: null,
      seq: 0,
      session: session.id,
    })
    expect(calls).toHaveLength(0)
  } finally {
    fetchSpy.mockRestore()
    restore()
  }
})

test('Magpie credential host changes are guarded and refreshed models fuel model candidates', async () => {
  using f = fixture()
  const restore = isolateEnv(f)
  const secret = crypto.randomUUID()
  try {
    const settings = new SettingsStore(f.home)
    await settings.update({ providers: { magpie: { baseURL: 'https://one.invalid', compatible: 'anthropic' } } })
    await settings.setCredential('magpie', secret)
    expect(settings.view().credentials?.magpie).toBe('file')
    expect(settings.view().models.filter((model) => model.provider === 'magpie')).toEqual([])
    await expect(
      settings.update({ providers: { magpie: { baseURL: 'https://two.invalid', compatible: 'anthropic' } } }),
    ).rejects.toThrow(/saved key/)
    const same = await settings.update({
      providers: { magpie: { baseURL: 'https://one.invalid/v1', compatible: 'anthropic' } },
    })
    expect(same.providers.magpie?.baseURL).toBe('https://one.invalid/v1')
    const mock = spyOn(web, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url.endsWith('/api/hello')) return Response.json({ version: '3' })
      return Response.json({ data: [{ id: 'auto/pick', context_window: 32000 }, { id: 'vendor/other' }] })
    })
    try {
      const status = await settings.refreshMagpie()
      expect(status).toMatchObject({ reachable: true, version: '3', auth: 'file' })
      const view = settings.view()
      expect(view.models).toContainEqual({ provider: 'magpie', id: 'auto/pick', contextWindow: 32000 })
      expect(view.models).toContainEqual({ provider: 'magpie', id: 'vendor/other' })
      expect(new SettingsStore(f.home).view().models.filter((model) => model.provider === 'magpie')).toEqual([])
      await settings.update({ defaultModel: { provider: 'magpie', id: 'vendor/custom' } })
      expect(settings.view().models).toContainEqual({ provider: 'magpie', id: 'vendor/custom' })
    } finally {
      mock.mockRestore()
    }
    await settings.setCredential('magpie', null)
    expect(settings.view().credentials?.magpie).toBeUndefined()
    expect(settings.view().models.filter((model) => model.provider === 'magpie')).toEqual([])
    const local = await settings.update({ providers: { magpie: { baseURL: null, compatible: 'anthropic' } } })
    expect(local.credentials?.magpie).toBeUndefined()
    expect(local.models).toContainEqual({ provider: 'magpie', id: 'vendor/custom' })
  } finally {
    restore()
  }
})
