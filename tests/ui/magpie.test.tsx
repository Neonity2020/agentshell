import { afterAll, afterEach, expect, spyOn, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { MagpieRoute } from '../../src/components/layout/MagpieRoute'
import { MagpieSettings } from '../../src/components/layout/MagpieSettings'
import { ProviderSetup } from '../../src/components/layout/ProviderSetup'
import { setToken } from '../../src/lib/api'
import { Language } from '../../src/lib/i18n'
import type { MagpieRoute as MagpieRouteInfo, MagpieStatus, Settings } from '../../src/shared/protocol'
import { web } from '../lib/fixture'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

GlobalRegistrator.register({ url: 'http://127.0.0.1:7317/' })
globalThis.IS_REACT_ACT_ENVIRONMENT = true

afterAll(() => GlobalRegistrator.unregister())

afterEach(() => {
  document.body.innerHTML = ''
})

const origin = 'http://127.0.0.1:7317'

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const failure = (status: number, code: string, message: string) => json({ error: { code, message } }, status)
const pending = (signal?: AbortSignal | null) =>
  new Promise<Response>((_resolve, reject) => {
    const abort = () => reject(new Error('aborted'))
    if (signal?.aborted) abort()
    else signal?.addEventListener('abort', abort, { once: true })
  })

function baseSettings(overrides: Partial<Settings> = {}): Settings {
  return {
    defaultModel: { provider: 'deepseek', id: 'deepseek-chat' },
    models: [],
    approvalMode: 'ask',
    contextWindow: 128000,
    compactionThreshold: 0.8,
    providers: {},
    credentials: {},
    ...overrides,
  }
}

function status(overrides: Partial<MagpieStatus> = {}): MagpieStatus {
  return {
    baseURL: 'https://remote.invalid',
    compatible: 'openai',
    auth: 'file',
    reachable: true,
    version: '2.0.0',
    models: [
      { id: 'auto/team', displayName: 'Team', contextWindow: 128000, routeGroup: true },
      { id: 'vendor/model', routeGroup: false },
    ],
    ...overrides,
  }
}

interface Recorded {
  method: string
  path: string
  search: string
  body: unknown
}

function serve(route: (request: Recorded, signal?: AbortSignal | null) => Response | Promise<Response>) {
  const requests: Recorded[] = []
  const spy = spyOn(web, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(String(input), origin)
    const request: Recorded = {
      method: (init?.method ?? 'GET').toUpperCase(),
      path: url.pathname,
      search: url.search,
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
    }
    requests.push(request)
    return route(request, init?.signal)
  })
  return { requests, restore: () => spy.mockRestore() }
}

function mount(node: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  act(() => root.render(<QueryClientProvider client={client}>{node}</QueryClientProvider>))
  return {
    container,
    async flush(rounds = 6) {
      for (let round = 0; round < rounds; round++)
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 0))
        })
    },
    rerender(next: ReactNode) {
      act(() => root.render(<QueryClientProvider client={client}>{next}</QueryClientProvider>))
    },
    unmount: () => act(() => root.unmount()),
  }
}

function field(name: string) {
  const element = document.querySelector<HTMLInputElement | HTMLSelectElement>(`[name="${name}"]`)
  if (!element) throw new Error(`Missing field ${name}`)
  return element
}

function button(label: string) {
  const match = [...document.querySelectorAll('button')].find((element) => element.textContent === label)
  if (!match) throw new Error(`Missing button ${label}`)
  return match
}

function submit() {
  const form = document.querySelector('form')
  if (!form) throw new Error('Missing form')
  act(() => {
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  })
}

test('Magpie settings render gateway status, catalog and save validated configuration with a key', async () => {
  setToken('board-token')
  let serverSettings = baseSettings({
    providers: { magpie: { baseURL: 'https://remote.invalid/v1', compatible: 'openai', apiKeyEnv: 'MAGPIE_TEST_KEY' } },
    credentials: { magpie: 'file' },
  })
  const { requests, restore } = serve((request) => {
    if (request.path === '/api/settings' && request.method === 'GET') return json(serverSettings)
    if (request.path === '/api/settings/magpie' && request.method === 'GET') return json(status())
    if (request.path === '/api/settings' && request.method === 'PUT') {
      const body = request.body as Partial<Settings>
      serverSettings = { ...serverSettings, providers: body.providers ?? {}, credentials: { magpie: 'file' } }
      return json(serverSettings)
    }
    if (request.path === '/api/settings/credentials' && request.method === 'POST') {
      const body = request.body as { apiKey: string | null }
      serverSettings = {
        ...serverSettings,
        credentials: body.apiKey ? { magpie: 'file' } : {},
      }
      return json(serverSettings)
    }
    return failure(404, 'not_found', 'No such route.')
  })
  try {
    const view = mount(
      <Language.Provider value="en">
        <MagpieSettings />
      </Language.Provider>,
    )
    await view.flush()
    const text = document.body.textContent ?? ''
    expect(text).toContain('Magpie gateway')
    expect(text).toContain('Gateway address: https://remote.invalid')
    expect(text).toContain('Saved in auth.json (0600)')
    expect(text).toContain('Reachable · v2.0.0')
    expect(text).toContain('Route groups (1)')
    expect(text).toContain('auto/team')
    expect(text).toContain('Team')
    expect(text).toContain('128,000 tokens')
    expect(text).toContain('Models (1)')
    expect(text).toContain('vendor/model')
    expect(view.container.querySelector('.magpie-status')?.getAttribute('data-auth')).toBe('file')

    field('baseURL').value = 'https://next.invalid/'
    field('protocol').value = 'openai-responses'
    field('apiKeyEnv').value = 'MAGPIE_NEXT_KEY'
    field('apiKey').value = 'file-key-123'
    submit()
    await view.flush(10)

    const put = requests.find((request) => request.method === 'PUT' && request.path === '/api/settings')
    expect(put?.body).toEqual({
      providers: {
        magpie: { baseURL: 'https://next.invalid/', compatible: 'openai-responses', apiKeyEnv: 'MAGPIE_NEXT_KEY' },
      },
    })
    const credential = requests.find(
      (request) => request.method === 'POST' && request.path === '/api/settings/credentials',
    )
    expect(credential?.body).toEqual({
      provider: 'magpie',
      apiKey: 'file-key-123',
      baseURL: 'https://next.invalid/',
    })
    expect(document.body.textContent).toContain('Magpie settings saved')
    expect(field('apiKey').value).toBe('')

    const before = requests.length
    field('apiKey').value = 'x'.repeat(513)
    submit()
    await view.flush()
    expect(document.body.textContent).toContain('Enter a valid API key without spaces.')
    expect(requests).toHaveLength(before)

    field('apiKey').value = ''
    field('baseURL').value = 'ftp://bad'
    submit()
    await view.flush()
    expect(document.body.textContent).toContain('Check the gateway address, protocol and environment variable name.')
    expect(requests).toHaveLength(before)
    view.unmount()
  } finally {
    restore()
    setToken(null)
  }
})

test('Magpie refresh updates the catalog, failures stay localized and saved keys can be removed', async () => {
  setToken('board-token')
  let serverSettings = baseSettings({
    providers: { magpie: { baseURL: 'https://remote.invalid/v1', compatible: 'openai' } },
    credentials: { magpie: 'file' },
  })
  let current = status()
  let refreshStatus = 200
  const { requests, restore } = serve((request) => {
    if (request.path === '/api/settings' && request.method === 'GET') return json(serverSettings)
    if (request.path === '/api/settings/magpie' && request.method === 'GET') return json(current)
    if (request.path === '/api/settings/magpie/refresh' && request.method === 'POST') {
      if (refreshStatus !== 200) return failure(500, 'internal', 'Gateway refresh unavailable.')
      current = status({
        version: '3.0.0',
        checkedAt: 5,
        models: [{ id: 'auto/fresh', routeGroup: true }],
      })
      return json(current)
    }
    if (request.path === '/api/settings/credentials' && request.method === 'POST') {
      const body = request.body as { apiKey: string | null }
      serverSettings = {
        ...serverSettings,
        credentials: body.apiKey ? { magpie: 'file' } : {},
      }
      current = status({ auth: body.apiKey ? 'file' : 'missing', reachable: undefined, models: [] })
      return json(serverSettings)
    }
    return failure(404, 'not_found', 'No such route.')
  })
  try {
    const view = mount(
      <Language.Provider value="zh-CN">
        <MagpieSettings />
      </Language.Provider>,
    )
    await view.flush()
    expect(document.body.textContent).toContain('Magpie 网关')
    expect(document.body.textContent).toContain('可连接 · v2.0.0')

    act(() => button('刷新网关').click())
    await view.flush(10)
    expect(requests.some((request) => request.path === '/api/settings/magpie/refresh')).toBe(true)
    expect(document.body.textContent).toContain('可连接 · v3.0.0')
    expect(document.body.textContent).toContain('auto/fresh')
    expect(document.body.textContent).toContain('路由组（1）')

    refreshStatus = 500
    act(() => button('刷新网关').click())
    await view.flush(10)
    expect(document.body.textContent).toContain('无法刷新网关状态。')

    act(() => button('移除已保存的密钥').click())
    await view.flush(10)
    const removed = requests.find(
      (request) => request.method === 'POST' && request.path === '/api/settings/credentials',
    )
    expect(removed?.body).toEqual({ provider: 'magpie', apiKey: null })
    expect(document.body.textContent).toContain('已移除保存的 Magpie 密钥')
    expect(document.body.textContent).toContain('需要 API 密钥')
    view.unmount()
  } finally {
    restore()
    setToken(null)
  }
})

test('Magpie settings offer a retry when the status request fails', async () => {
  setToken('board-token')
  let failStatus = true
  const serverSettings = baseSettings({ providers: { magpie: { baseURL: 'https://remote.invalid/base' } } })
  const { requests, restore } = serve((request) => {
    if (request.path === '/api/settings') return json(serverSettings)
    if (request.path === '/api/settings/magpie') {
      if (failStatus) return failure(500, 'internal', 'Status unavailable.')
      return json(status({ auth: 'env', baseURL: 'https://remote.invalid/base' }))
    }
    return failure(404, 'not_found', 'No such route.')
  })
  try {
    const view = mount(
      <Language.Provider value="en">
        <MagpieSettings />
      </Language.Provider>,
    )
    await view.flush()
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('Status unavailable.')
    failStatus = false
    act(() => button('Retry').click())
    await view.flush(10)
    expect(document.querySelector('[role="alert"]')).toBeNull()
    expect(document.body.textContent).toContain('Environment variable')
    expect(document.body.textContent).toContain('MAGPIE_API_KEY')
    expect(requests.filter((request) => request.path === '/api/settings/magpie')).toHaveLength(2)
    view.unmount()
  } finally {
    restore()
    setToken(null)
  }
})

test('Magpie route stays hidden for other providers and renders an idle route once', async () => {
  setToken('board-token')
  const route: MagpieRouteInfo = {
    asked: 'auto/team',
    group: 'auto/team',
    rule: 'fast',
    pick: 'high',
    model: 'a/b',
    effort: 'high',
    done: true,
    status: 'ok',
    served: 'a/b',
    tries: [
      { model: 'x/y', account: 'acct', status: 'failed', fail: 'rate_limited' },
      { model: 'a/b', status: 'ok' },
    ],
  }
  const { requests, restore } = serve((request) => {
    if (request.path === '/api/sessions/s1/magpie/route') return json({ route, seq: 3, session: 's1' })
    return failure(404, 'not_found', 'No such route.')
  })
  try {
    const view = mount(
      <Language.Provider value="en">
        <MagpieRoute id="s1" model={{ provider: 'deepseek', id: 'deepseek-chat' }} busy={false} />
      </Language.Provider>,
    )
    await view.flush()
    expect(requests).toHaveLength(0)
    expect(view.container.textContent).toBe('')

    view.rerender(
      <Language.Provider value="en">
        <MagpieRoute id="s1" model={{ provider: 'magpie', id: 'auto/team' }} busy={false} />
      </Language.Provider>,
    )
    await view.flush()
    expect(requests).toHaveLength(1)
    expect(requests[0]?.path).toBe('/api/sessions/s1/magpie/route')
    expect(requests[0]?.search).toBe('')
    const band = view.container.querySelector('.magpie-route')
    expect(band?.getAttribute('data-done')).toBe('true')
    const text = band?.textContent ?? ''
    expect(text).toContain('Served by a/b')
    expect(text).toContain('Status: ok')
    expect(text).toContain('Group: auto/team')
    expect(text).toContain('Rule: fast')
    expect(text).toContain('Pick: high')
    expect(text).toContain('x/y: rate_limited · Account: acct')
    expect(text).not.toContain('a/b: ok')

    view.rerender(
      <Language.Provider value="en">
        <MagpieRoute id="s1" model={{ provider: 'deepseek', id: 'deepseek-chat' }} busy={false} />
      </Language.Provider>,
    )
    await view.flush()
    expect(view.container.textContent).toBe('')
    expect(requests).toHaveLength(1)
    view.unmount()
  } finally {
    restore()
    setToken(null)
  }
})

test('Magpie route long-polls while busy and hides empty or failed answers', async () => {
  setToken('board-token')
  const first: MagpieRouteInfo = {
    asked: 'auto/team',
    status: 'running',
    model: 'a/b',
    rule: 'fast',
    done: false,
    tries: [{ model: 'x/y', account: 'acct', fail: 'rate_limited' }],
  }
  let calls = 0
  const { requests, restore } = serve((_request, signal) => {
    calls++
    if (calls === 1) return json({ route: first, seq: 5, session: 's1' })
    return pending(signal)
  })
  try {
    const view = mount(
      <Language.Provider value="en">
        <MagpieRoute id="s1" model={{ provider: 'magpie', id: 'auto/team' }} busy />
      </Language.Provider>,
    )
    await view.flush()
    expect(requests).toHaveLength(2)
    expect(requests[0]?.search).toBe('?after=0&wait=15')
    expect(requests[1]?.search).toBe('?after=5&wait=15')
    const text = view.container.textContent ?? ''
    expect(text).toContain('Trying a/b')
    expect(text).toContain('Status: running')
    expect(text).toContain('Rule: fast')
    expect(text).not.toContain('Served by')
    expect(text).toContain('x/y: rate_limited · Account: acct')
    view.unmount()
  } finally {
    restore()
    setToken(null)
  }

  let mode: 'null' | 'error' | 'done' = 'null'
  let doneCalls = 0
  const { requests: more, restore: restoreMore } = serve((_request, signal) => {
    if (mode === 'null') return json({ route: null, seq: 0, session: 's1' })
    if (mode === 'error') return failure(500, 'internal', 'Broken.')
    if (doneCalls++ === 0) return json({ route: { served: 'a/b', done: true, status: 'ok' }, seq: 2, session: 's1' })
    return pending(signal)
  })
  try {
    const view = mount(
      <Language.Provider value="en">
        <MagpieRoute id="s1" model={{ provider: 'magpie', id: 'auto/team' }} busy={false} />
      </Language.Provider>,
    )
    await view.flush()
    expect(view.container.textContent).toBe('')
    expect(more).toHaveLength(1)

    mode = 'error'
    view.rerender(
      <Language.Provider value="en">
        <MagpieRoute id="s2" model={{ provider: 'magpie', id: 'auto/team' }} busy={false} />
      </Language.Provider>,
    )
    await view.flush()
    expect(view.container.textContent).toBe('')

    mode = 'done'
    view.rerender(
      <Language.Provider value="en">
        <MagpieRoute id="s3" model={{ provider: 'magpie', id: 'auto/team' }} busy={true} />
      </Language.Provider>,
    )
    await view.flush()
    expect(view.container.textContent).toContain('Served by a/b')
    expect(view.container.textContent).toContain('Status: ok')
    view.unmount()
  } finally {
    restoreMore()
    setToken(null)
  }
})

test('provider setup leaves Magpie to its own settings section', () => {
  const html = renderToStaticMarkup(
    <ProviderSetup
      disabled={false}
      onSaved={() => {}}
      removeKey={() => {}}
      settings={baseSettings({
        providers: {
          magpie: { baseURL: 'https://remote.invalid/v1', compatible: 'anthropic' },
          acme: { compatible: 'openai', modelId: 'model' },
        },
        credentials: { magpie: 'file', acme: 'env' },
      })}
    />,
  )
  expect(html).toContain('aria-label="acme"')
  expect(html).not.toContain('aria-label="magpie"')
})
