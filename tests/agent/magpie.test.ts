import { expect, test } from 'bun:test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createProvider, credentials } from '../../src/agent/provider'
import {
  fetchMagpieRoute,
  isMagpieLoopback,
  MAGPIE_DEFAULT_BASE_URL,
  MAGPIE_DEFAULT_ENV,
  MAGPIE_DEFAULT_PORT,
  MAGPIE_LOCAL_KEY,
  magpieBaseUrl,
  magpieCredential,
  magpieEnvName,
  magpieExplicitKey,
  magpieProtocol,
  magpieStatus,
  normalizeMagpieBaseUrl,
  normalizeMagpieRouteResponse,
  parseMagpieModels,
  refreshMagpieCatalog,
} from '../../src/agent/provider/magpie'
import type { ModelRequest } from '../../src/agent/types'
import { providerProtocol } from '../../src/shared/protocol'
import { fixture } from './fixture'

function isolateEnv(f: { root: string }) {
  const keys = ['MAGPIE_BASE_URL', 'MAGPIE_API_KEY', 'MAGPIE_TEST_KEY', 'XDG_CONFIG_HOME']
  const previous = keys.map((key) => [key, process.env[key]] as const)
  process.env.XDG_CONFIG_HOME = join(f.root, 'xdg')
  for (const key of ['MAGPIE_BASE_URL', 'MAGPIE_API_KEY', 'MAGPIE_TEST_KEY']) delete process.env[key]
  return () => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}

function fetchMock(handler: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  const calls: { url: string; headers: Headers; init?: RequestInit }[] = []
  const previous = globalThis.fetch
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      calls.push({ url, headers: new Headers(init?.headers), init })
      return handler(url, init)
    },
    { preconnect: () => undefined },
  )
  return {
    calls,
    restore: () => {
      globalThis.fetch = previous
    },
  }
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

test('normalizeMagpieBaseUrl normalizes roots and rejects non-HTTP URLs', () => {
  expect(normalizeMagpieBaseUrl('http://127.0.0.1:3425')).toBe('http://127.0.0.1:3425')
  expect(normalizeMagpieBaseUrl(' http://127.0.0.1:3425/ ')).toBe('http://127.0.0.1:3425')
  expect(normalizeMagpieBaseUrl('http://127.0.0.1:3425/v1')).toBe('http://127.0.0.1:3425')
  expect(normalizeMagpieBaseUrl('http://127.0.0.1:3425/v1/')).toBe('http://127.0.0.1:3425')
  expect(normalizeMagpieBaseUrl('https://magpie.example/gw/V1/')).toBe('https://magpie.example/gw')
  for (const invalid of [
    'ftp://127.0.0.1:3425',
    'http://',
    'http://user:password@localhost:3425',
    'http://localhost/?a=1',
    'http://localhost/#hash',
  ]) {
    expect(normalizeMagpieBaseUrl(invalid)).toBeUndefined()
  }
})

test('magpieBaseUrl discovers configuration, environment, settings file port and default', () => {
  using f = fixture()
  const restore = isolateEnv(f)
  try {
    expect(MAGPIE_DEFAULT_PORT).toBe(3425)
    expect(MAGPIE_DEFAULT_BASE_URL).toBe('http://127.0.0.1:3425')
    expect(magpieBaseUrl()).toBe(MAGPIE_DEFAULT_BASE_URL)
    const dir = join(f.root, 'xdg', 'magpie')
    mkdirSync(dir, { recursive: true })
    const file = join(dir, 'settings.json')
    writeFileSync(file, JSON.stringify({ port: 4567, unrelated: true }))
    expect(magpieBaseUrl()).toBe('http://127.0.0.1:4567')
    writeFileSync(file, JSON.stringify({ port: '4568' }))
    expect(magpieBaseUrl()).toBe('http://127.0.0.1:4568')
    for (const bad of [
      '{',
      '[]',
      JSON.stringify({ port: 0 }),
      JSON.stringify({ port: 70000 }),
      JSON.stringify({ port: 4.5 }),
      JSON.stringify({ port: 'abc' }),
    ]) {
      writeFileSync(file, bad)
      expect(magpieBaseUrl()).toBe(MAGPIE_DEFAULT_BASE_URL)
    }
    writeFileSync(file, JSON.stringify({ port: 4567 }))
    process.env.MAGPIE_BASE_URL = 'https://env.invalid/v1/'
    expect(magpieBaseUrl()).toBe('https://env.invalid')
    expect(magpieBaseUrl({ magpie: { baseURL: 'https://config.invalid/v1/' } })).toBe('https://config.invalid')
    expect(magpieBaseUrl({ magpie: { baseURL: null } })).toBe('https://env.invalid')
    expect(magpieBaseUrl({ magpie: { baseURL: 'ftp://invalid' } })).toBe('https://env.invalid')
    process.env.MAGPIE_BASE_URL = 'ftp://invalid'
    writeFileSync(file, '{')
    expect(magpieBaseUrl()).toBe(MAGPIE_DEFAULT_BASE_URL)
  } finally {
    restore()
  }
})

test('Magpie protocol, loopback detection and credential precedence follow the spec', () => {
  using f = fixture()
  const restore = isolateEnv(f)
  const secret = crypto.randomUUID()
  const fileKey = crypto.randomUUID()
  try {
    expect(magpieProtocol()).toBe('anthropic')
    expect(magpieProtocol({ magpie: { compatible: 'openai-responses' } })).toBe('openai-responses')
    expect(MAGPIE_DEFAULT_ENV).toBe('MAGPIE_API_KEY')
    expect(magpieEnvName()).toBe('MAGPIE_API_KEY')
    expect(magpieEnvName({ apiKeyEnv: 'MAGPIE_TEST_KEY' })).toBe('MAGPIE_TEST_KEY')
    for (const url of ['http://localhost:3425', 'http://127.0.0.1:3425', 'http://127.9.8.7:1', 'http://[::1]:3425']) {
      expect(isMagpieLoopback(url)).toBe(true)
    }
    for (const url of ['https://remote.invalid', 'http://192.168.1.2:3425', 'http://127.0.0.1.evil.invalid', 'bad']) {
      expect(isMagpieLoopback(url)).toBe(false)
    }
    expect(magpieExplicitKey(undefined, undefined)).toBeUndefined()
    expect(magpieCredential(undefined, {})).toEqual({ apiKey: MAGPIE_LOCAL_KEY, auth: 'local' })
    expect(magpieCredential({ magpie: { baseURL: 'https://remote.invalid' } }, {})).toEqual({ auth: 'missing' })
    expect(magpieCredential({ magpie: { baseURL: 'https://remote.invalid' } }, { magpie: fileKey })).toEqual({
      apiKey: fileKey,
      auth: 'file',
    })
    expect(magpieExplicitKey({ apiKeyEnv: 'MAGPIE_TEST_KEY' }, fileKey)).toEqual({ apiKey: fileKey, source: 'file' })
    process.env.MAGPIE_TEST_KEY = secret
    expect(magpieExplicitKey({ apiKeyEnv: 'MAGPIE_TEST_KEY' }, fileKey)).toEqual({ apiKey: secret, source: 'env' })
    expect(
      magpieCredential({ magpie: { baseURL: 'https://remote.invalid', apiKeyEnv: 'MAGPIE_TEST_KEY' } }, {}),
    ).toEqual({ apiKey: secret, auth: 'env' })
    process.env.MAGPIE_API_KEY = `  ${secret}  `
    expect(magpieCredential({ magpie: { baseURL: 'https://remote.invalid' } }, { magpie: fileKey })).toEqual({
      apiKey: secret,
      auth: 'env',
    })
  } finally {
    restore()
  }
})

test('parseMagpieModels keeps known catalog fields, ignores unknown ones and flags route groups', () => {
  const raw = {
    object: 'list',
    data: [
      {
        id: 'auto/quick',
        display_name: 'Quick',
        owned_by: 'magpie',
        context_window: 128000,
        max_output_tokens: 16000,
        reasoning: true,
        reasoning_levels: ['high', 'low'],
        modalities: { input: ['text', 'image'], output: ['text'] },
        magpie_label: 'Quick · routing group',
        native_endpoints: ['/v1/messages'],
        extra: { ignored: true },
      },
      { id: 'group/team', context_length: 64000 },
      { id: 'provider/model' },
    ],
  }
  expect(parseMagpieModels(raw)).toEqual([
    {
      id: 'auto/quick',
      displayName: 'Quick',
      ownedBy: 'magpie',
      contextWindow: 128000,
      maxOutputTokens: 16000,
      reasoning: true,
      reasoningLevels: ['high', 'low'],
      inputModalities: ['text', 'image'],
      outputModalities: ['text'],
      label: 'Quick · routing group',
      nativeEndpoints: ['/v1/messages'],
      routeGroup: true,
    },
    { id: 'group/team', contextWindow: 64000, routeGroup: true },
    { id: 'provider/model', routeGroup: false },
  ])
  expect(parseMagpieModels([{ id: 'plain' }])).toEqual([{ id: 'plain', routeGroup: false }])
  for (const bad of [
    null,
    {},
    { data: null },
    { data: [{ display_name: 'no id' }] },
    { data: [{ id: '' }] },
    { data: [{ id: 'x', context_window: 0 }] },
    { data: [null] },
  ]) {
    expect(() => parseMagpieModels(bad)).toThrow()
  }
})

test('refreshMagpieCatalog probes the gateway with protocol auth and reports failures', async () => {
  using f = fixture()
  const restore = isolateEnv(f)
  const secret = crypto.randomUUID()
  const catalog = {
    data: [
      { id: 'auto/fast', display_name: 'Fast', unknown: true },
      { id: 'demo/chat', context_window: 8192 },
    ],
  }
  try {
    let mock = fetchMock((url) =>
      url.endsWith('/api/hello') ? json({ name: 'magpie', version: '1.2.3' }) : json(catalog),
    )
    try {
      const result = await refreshMagpieCatalog(undefined, {})
      expect(result.reachable).toBe(true)
      expect(result.version).toBe('1.2.3')
      expect(typeof result.checkedAt).toBe('number')
      expect('error' in result).toBe(false)
      expect(result.models).toEqual([
        { id: 'auto/fast', displayName: 'Fast', routeGroup: true },
        { id: 'demo/chat', contextWindow: 8192, routeGroup: false },
      ])
      expect(mock.calls.map((call) => call.url).sort()).toEqual([
        'http://127.0.0.1:3425/api/hello',
        'http://127.0.0.1:3425/v1/models',
      ])
      const modelsCall = mock.calls.find((call) => call.url.endsWith('/v1/models'))
      expect(modelsCall?.headers.get('x-api-key')).toBe(MAGPIE_LOCAL_KEY)
      expect(modelsCall?.headers.get('authorization')).toBeNull()
      expect(modelsCall?.headers.get('accept')).toBe('application/json')
      expect(modelsCall?.init?.redirect).toBe('error')
    } finally {
      mock.restore()
    }

    process.env.MAGPIE_API_KEY = secret
    for (const compatible of ['openai', 'openai-responses'] as const) {
      mock = fetchMock((url) => (url.endsWith('/api/hello') ? new Response('', { status: 404 }) : json(catalog)))
      try {
        const result = await refreshMagpieCatalog({ magpie: { baseURL: 'https://remote.invalid/v1', compatible } }, {})
        expect(result.reachable).toBe(true)
        expect('version' in result).toBe(false)
        expect(mock.calls.map((call) => call.url).sort()).toEqual([
          'https://remote.invalid/api/hello',
          'https://remote.invalid/v1/models',
        ])
        const modelsCall = mock.calls.find((call) => call.url.endsWith('/v1/models'))
        expect(modelsCall?.headers.get('authorization')).toBe(`Bearer ${secret}`)
        expect(modelsCall?.headers.get('x-api-key')).toBeNull()
      } finally {
        mock.restore()
      }
    }

    // A slow /api/hello probe is optional and times out without failing the refresh.
    mock = fetchMock((url) => (url.endsWith('/api/hello') ? new Promise<Response>(() => {}) : json(catalog)))
    try {
      const result = await refreshMagpieCatalog(undefined, {})
      expect(result.reachable).toBe(true)
      expect('version' in result).toBe(false)
    } finally {
      mock.restore()
    }

    // A hello response with invalid JSON simply yields no version.
    mock = fetchMock((url) => (url.endsWith('/api/hello') ? new Response('bad', { status: 200 }) : json(catalog)))
    try {
      expect((await refreshMagpieCatalog(undefined, {})).version).toBeUndefined()
    } finally {
      mock.restore()
    }

    delete process.env.MAGPIE_API_KEY
    mock = fetchMock(() => {
      throw new Error('must not be called')
    })
    try {
      const missing = await refreshMagpieCatalog({ magpie: { baseURL: 'https://remote.invalid' } }, {})
      expect(missing).toMatchObject({ reachable: false, models: [], error: expect.stringMatching(/API key/) })
      expect(typeof missing.checkedAt).toBe('number')
      expect(mock.calls).toHaveLength(0)
    } finally {
      mock.restore()
    }

    for (const [handler, error] of [
      [() => json({ error: 'unavailable' }, 503), /HTTP 503/],
      [() => new Response('not json', { status: 200 }), /invalid model list/],
      [() => json({ data: [{ display_name: 'missing id' }] }), /invalid model list/],
      [() => Promise.reject(new Error(`offline ${secret}`)), /Could not reach/],
    ] as const) {
      mock = fetchMock((url) => (url.endsWith('/api/hello') ? new Response('', { status: 404 }) : handler()))
      try {
        const failed = await refreshMagpieCatalog(undefined, {})
        expect(failed).toMatchObject({ reachable: false, models: [], error: expect.stringMatching(error) })
        expect(JSON.stringify(failed).includes(secret)).toBe(false)
      } finally {
        mock.restore()
      }
    }

    // Errors pass through the redactor and non-probe failures keep the generic message.
    mock = fetchMock(() => json({ error: 'private' }, 401))
    try {
      const redacted = await refreshMagpieCatalog(undefined, {}, (text) => text.replace('401', '[masked]'))
      expect(redacted.error).toBe('The Magpie gateway answered HTTP [masked].')
    } finally {
      mock.restore()
    }
    const previous = globalThis.fetch
    globalThis.fetch = Object.assign(
      () => {
        throw new Error(`sync ${secret}`)
      },
      { preconnect: () => undefined },
    ) as unknown as typeof fetch
    try {
      const failed = await refreshMagpieCatalog(undefined, {}, (text) => text.replace(secret, '[masked]'))
      expect(failed).toMatchObject({ reachable: false, models: [], error: 'Could not reach the Magpie gateway.' })
    } finally {
      globalThis.fetch = previous
    }
  } finally {
    restore()
  }
})

test('magpieStatus reports resolved connection details without network access', () => {
  using f = fixture()
  const restore = isolateEnv(f)
  const mock = fetchMock(() => {
    throw new Error('unexpected network')
  })
  try {
    expect(magpieStatus(undefined, {}, { models: [] })).toEqual({
      baseURL: 'http://127.0.0.1:3425',
      compatible: 'anthropic',
      auth: 'local',
      models: [],
    })
    expect(
      magpieStatus(
        { magpie: { baseURL: 'https://remote.invalid/v1/', compatible: 'openai-responses' } },
        { magpie: 'file-key' },
        { reachable: false, checkedAt: 10, error: 'down', models: [] },
      ),
    ).toEqual({
      baseURL: 'https://remote.invalid',
      compatible: 'openai-responses',
      auth: 'file',
      reachable: false,
      checkedAt: 10,
      error: 'down',
      models: [],
    })
    const models = [{ id: 'auto/x', routeGroup: true }]
    expect(
      magpieStatus(
        { magpie: { baseURL: 'https://remote.invalid' } },
        {},
        { reachable: true, version: '9', checkedAt: 20, models },
      ),
    ).toEqual({
      baseURL: 'https://remote.invalid',
      compatible: 'anthropic',
      auth: 'missing',
      reachable: true,
      version: '9',
      checkedAt: 20,
      models,
    })
    expect(mock.calls).toHaveLength(0)
  } finally {
    mock.restore()
    restore()
  }
})

test('normalizeMagpieRouteResponse normalizes route fields and rejects malformed payloads', () => {
  expect(normalizeMagpieRouteResponse(null, 's')).toBeUndefined()
  expect(normalizeMagpieRouteResponse([], 's')).toBeUndefined()
  expect(normalizeMagpieRouteResponse({ route: null, seq: 0 }, 's')).toEqual({
    route: null,
    seq: 0,
    session: 's',
  })
  expect(normalizeMagpieRouteResponse({ route: {}, seq: 1, session: 'ignored', extra: true }, 's')).toEqual({
    route: {},
    seq: 1,
    session: 's',
  })
  for (const bad of [
    { route: null },
    { route: null, seq: -1 },
    { route: null, seq: 1.5 },
    { route: null, seq: '1' },
    { seq: 1 },
    { route: 'bad', seq: 1 },
    { route: null, seq: Number.NaN },
  ]) {
    expect(normalizeMagpieRouteResponse(bad, 's')).toBeUndefined()
  }
  const circular: Record<string, unknown> = {}
  circular.self = circular
  const full = {
    route: {
      asked: 'auto/team',
      group: 'auto/team',
      rule: { name: 'fast', pick: 'high', unknown: true },
      pick: 'fallback-pick',
      model: 'a/b',
      effort: 'low',
      done: true,
      status: 'ok',
      served: 'c/d',
      extra: 'ignored',
      tries: [
        {
          model: 'x/y',
          account: 'acct-1',
          status: 'failed',
          fail: { reason: 'rate_limited', extra: 1 },
          error: { status: 429 },
          unknown: true,
        },
        { model: 'a/b', account: 'acct-2', status: 200, fail: 'timeout', error: 503 },
        { model: 'z/z', fail: { message: 'boom' } },
        { model: 'w/w', fail: { code: 'bad' } },
        { model: 'v/v', fail: { kind: 'net' } },
        { model: 'u/u', fail: { name: 'Err' } },
        { model: 't/t', fail: { type: 'x' } },
        { model: 's/s', fail: { fail: 'inner' } },
        { model: 'r/r', fail: { other: 'json' } },
        { model: 'q/q', fail: { other: circular } },
        null,
      ],
    },
    seq: 4,
    session: 'other',
    extra: 1,
  }
  expect(normalizeMagpieRouteResponse(full, 's')).toEqual({
    route: {
      asked: 'auto/team',
      group: 'auto/team',
      rule: 'fast',
      pick: 'high',
      model: 'a/b',
      effort: 'low',
      done: true,
      status: 'ok',
      served: 'c/d',
      tries: [
        { model: 'x/y', account: 'acct-1', status: 'failed', fail: 'rate_limited', error: '429' },
        { model: 'a/b', account: 'acct-2', status: '200', fail: 'timeout', error: '503' },
        { model: 'z/z', fail: 'boom' },
        { model: 'w/w', fail: 'bad' },
        { model: 'v/v', fail: 'net' },
        { model: 'u/u', fail: 'Err' },
        { model: 't/t', fail: 'x' },
        { model: 's/s', fail: 'inner' },
        { model: 'r/r', fail: '{"other":"json"}' },
        { model: 'q/q' },
        {},
      ],
    },
    seq: 4,
    session: 's',
  })
  expect(
    normalizeMagpieRouteResponse(
      { route: { rule: { id: 7, pick: 'p' }, pick: 'top', tries: 'nope', done: 'yes' }, seq: 2 },
      's',
    ),
  ).toEqual({ route: { rule: '7', pick: 'p' }, seq: 2, session: 's' })
  expect(normalizeMagpieRouteResponse({ route: { rule: 'order', pick: 'top' }, seq: 3 }, 's')).toEqual({
    route: { rule: 'order', pick: 'top' },
    seq: 3,
    session: 's',
  })
  for (const [rule, value] of [
    [{ rule: 'r' }, 'r'],
    [{ label: 'l' }, 'l'],
    [{ title: 't' }, 't'],
    [{ kind: 'k' }, 'k'],
    [{ pick: 'only' }, undefined],
    [{}, undefined],
    ['', undefined],
    [null, undefined],
  ] as const) {
    const route = normalizeMagpieRouteResponse({ route: { rule }, seq: 0 }, 's')?.route
    expect(route?.rule).toBe(value)
  }
})

test('fetchMagpieRoute forwards query parameters and auth, and falls back to an empty route', async () => {
  using f = fixture()
  const restore = isolateEnv(f)
  const secret = crypto.randomUUID()
  const providers = {
    magpie: {
      baseURL: 'https://remote.invalid/v1/',
      compatible: 'openai' as const,
      apiKeyEnv: 'MAGPIE_TEST_KEY',
    },
  }
  const keys = { magpie: secret }
  const empty = (session: string) => ({ route: null, seq: 0, session })
  try {
    let mock = fetchMock(() =>
      json({
        route: {
          model: 'a/b',
          rule: { name: 'fast' },
          tries: [{ model: 'x/y', fail: { reason: 'busy' }, unknown: 1 }],
          extra: 1,
        },
        seq: 7,
        session: 'ignored',
        extra: 1,
      }),
    )
    try {
      const result = await fetchMagpieRoute(providers, keys, { session: 'sess-1', after: 4, wait: 2 })
      expect(result).toEqual({
        route: { rule: 'fast', model: 'a/b', tries: [{ model: 'x/y', fail: 'busy' }] },
        seq: 7,
        session: 'sess-1',
      })
      expect(mock.calls).toHaveLength(1)
      const call = mock.calls[0]
      expect(call?.url).toBe('https://remote.invalid/v1/magpie/route?session=sess-1&after=4&wait=2')
      expect(call?.headers.get('authorization')).toBe(`Bearer ${secret}`)
      expect(call?.headers.get('x-api-key')).toBeNull()
      expect(call?.headers.get('accept')).toBe('application/json')
      expect(call?.init?.redirect).toBe('error')
    } finally {
      mock.restore()
    }

    mock = fetchMock(() => json({ route: null, seq: 0, session: 's' }))
    try {
      expect(await fetchMagpieRoute(undefined, {}, { session: 's' })).toEqual(empty('s'))
      expect(mock.calls[0]?.url).toBe('http://127.0.0.1:3425/v1/magpie/route?session=s')
      expect(mock.calls[0]?.headers.get('x-api-key')).toBe(MAGPIE_LOCAL_KEY)
    } finally {
      mock.restore()
    }

    mock = fetchMock(() => {
      throw new Error('unexpected')
    })
    try {
      expect(await fetchMagpieRoute({ magpie: { baseURL: 'https://remote.invalid' } }, {}, { session: 's' })).toEqual(
        empty('s'),
      )
      expect(mock.calls).toHaveLength(0)
    } finally {
      mock.restore()
    }

    for (const handler of [
      () => json({ error: 'nope' }, 503),
      () => new Response('bad', { status: 200 }),
      () => json({ route: 'bad', seq: 1 }),
      () => {
        throw new Error('offline')
      },
    ]) {
      mock = fetchMock(handler)
      try {
        expect(await fetchMagpieRoute(undefined, {}, { session: 's' })).toEqual(empty('s'))
      } finally {
        mock.restore()
      }
    }

    mock = fetchMock((_url, init) => {
      expect(init?.signal?.aborted).toBe(true)
      throw new Error('aborted')
    })
    try {
      const aborted = new AbortController()
      aborted.abort()
      expect(await fetchMagpieRoute(undefined, {}, { session: 's', signal: aborted.signal })).toEqual(empty('s'))
    } finally {
      mock.restore()
    }

    const called = Promise.withResolvers<void>()
    mock = fetchMock(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
          called.resolve()
        }),
    )
    try {
      const outer = new AbortController()
      const pending = fetchMagpieRoute(undefined, {}, { session: 's', wait: 1, signal: outer.signal })
      await called.promise
      outer.abort()
      expect(await pending).toEqual(empty('s'))
    } finally {
      mock.restore()
    }
  } finally {
    restore()
  }
})

test('Magpie provider requests use protocol URLs, selected auth and the session header', async () => {
  using f = fixture()
  const restore = isolateEnv(f)
  const secret = crypto.randomUUID()
  const item = { id: 'msg1', type: 'message' }
  const usage = { input_tokens: 5, output_tokens: 2, total_tokens: 7 }
  const paths = { openai: '/chat/completions', 'openai-responses': '/responses', anthropic: '/messages' }
  const streams = {
    openai: [
      {
        choices: [{ index: 0, delta: { role: 'assistant', content: 'OK' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
      },
    ],
    'openai-responses': [
      { type: 'response.created', response: { id: 'r1', model: 'auto/team/chat', created_at: 1 } },
      { type: 'response.output_item.added', output_index: 0, item },
      { type: 'response.output_text.delta', item_id: item.id, output_index: 0, delta: 'OK' },
      { type: 'response.output_item.done', output_index: 0, item },
      { type: 'response.completed', response: { usage } },
    ],
    anthropic: [
      { type: 'message_start', message: { ...item, role: 'assistant', content: [], model: 'auto/team/chat', usage } },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'OK' } },
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 2 } },
      { type: 'message_stop' },
    ],
  }
  const request = (): ModelRequest => ({
    messages: [{ role: 'user', parts: [{ type: 'text', text: 'hi' }] }],
    system: 'system',
    tools: [],
    signal: new AbortController().signal,
  })
  const sse = (compatible: keyof typeof streams) =>
    streams[compatible].map((entry) => `data: ${JSON.stringify(entry)}\n\n`).join('')
  try {
    const model = { provider: 'magpie', id: 'auto/team/chat' }
    for (const compatible of providerProtocol.options) {
      const mock = fetchMock((url, init) => {
        expect(url).toBe(`http://127.0.0.1:4567/v1${paths[compatible]}`)
        const headers = new Headers(init?.headers)
        expect(headers.get('x-magpie-session')).toBe('session-1')
        expect(init?.redirect).toBe('error')
        if (compatible === 'anthropic') {
          expect(headers.get('x-api-key')).toBe(MAGPIE_LOCAL_KEY)
          expect(headers.get('authorization')).toBeNull()
        } else {
          expect(headers.get('authorization')).toBe(`Bearer ${MAGPIE_LOCAL_KEY}`)
          expect(headers.get('x-api-key')).toBeNull()
        }
        expect(JSON.parse(String(init?.body))).toMatchObject({ model: 'auto/team/chat', stream: true })
        return new Response(sse(compatible), { headers: { 'content-type': 'text/event-stream' } })
      })
      try {
        const provider = createProvider({
          model,
          providers: { magpie: { baseURL: 'http://127.0.0.1:4567/v1/', compatible } },
          sessionDir: f.sessionDir,
          sessionId: 'session-1',
        })
        expect(await Array.fromAsync(provider.stream({ ...request(), maxTokens: 1024 }))).toMatchObject([
          { type: 'text_delta', text: 'OK' },
          { type: 'usage', usage: { inputTokens: 5, outputTokens: 2 } },
          { type: 'done', stopReason: 'end_turn' },
        ])
        expect(mock.calls).toHaveLength(1)
      } finally {
        mock.restore()
      }
    }

    process.env.MAGPIE_TEST_KEY = secret
    const mock = fetchMock((_url, init) => {
      expect(new Headers(init?.headers).get('x-api-key')).toBe(secret)
      return new Response(sse('anthropic'), { headers: { 'content-type': 'text/event-stream' } })
    })
    try {
      const provider = createProvider({
        model: { provider: 'magpie', id: 'demo/chat' },
        providers: { magpie: { baseURL: 'http://127.0.0.1:4567', apiKeyEnv: 'MAGPIE_TEST_KEY' } },
        sessionDir: f.sessionDir,
      })
      await Array.fromAsync(provider.stream({ ...request(), maxTokens: 1024 }))
      expect(mock.calls[0]?.headers.has('x-magpie-session')).toBe(false)
    } finally {
      mock.restore()
    }

    const remote = { magpie: { baseURL: 'https://remote.invalid', compatible: 'anthropic' as const } }
    expect(() =>
      createProvider({ model: { provider: 'magpie', id: 'demo/chat' }, providers: remote, sessionDir: f.sessionDir }),
    ).toThrow(/Magpie API key/)
    expect(credentials('magpie', remote, {})).toEqual({})
    expect(credentials('magpie', { magpie: { baseURL: 'http://127.0.0.1:3425' } }, {})).toEqual({
      apiKey: MAGPIE_LOCAL_KEY,
    })
    expect(credentials('magpie', remote, { magpie: secret })).toEqual({ apiKey: secret })
  } finally {
    restore()
  }
})
