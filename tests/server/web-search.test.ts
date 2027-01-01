import { expect, spyOn, test } from 'bun:test'
import { chmodSync, existsSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { webSearchTool } from '../../src/agent/tools/web-search'
import { createApp } from '../../src/server/app'
import { SessionController } from '../../src/server/controller'
import { Hub } from '../../src/server/hub'
import { SettingsStore } from '../../src/server/settings'
import { SessionStore } from '../../src/server/store'
import { type WireEvent, webSearchSettingsSchema } from '../../src/shared/protocol'
import { fixture } from '../agent/fixture'

const ENV_KEYS = ['TAVILY_API_KEY', 'EXA_API_KEY'] as const

function isolateEnv() {
  const previous = ENV_KEYS.map((key) => [key, process.env[key]] as const)
  for (const key of ENV_KEYS) delete process.env[key]
  return () => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}

function setup(home: string) {
  const token = crypto.randomUUID()
  const app = createApp({ home, token, version: 'test', staticDir: null, extraOrigins: [] })
  app.setPort(45200)
  const send = (method: string, init: { body?: unknown; auth?: boolean } = {}) => {
    const headers: Record<string, string> = { host: '127.0.0.1:45200' }
    if (init.auth !== false) headers.authorization = `Bearer ${token}`
    if (init.body !== undefined) headers['content-type'] = 'application/json'
    return app.fetch(
      new Request('http://127.0.0.1:45200/api/settings/web-search', {
        method,
        headers,
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
      }),
    )
  }
  const load = async () => webSearchSettingsSchema.parse(await (await send('GET')).json())
  const put = (body: unknown) => send('PUT', { body })
  return { send, load, put, [Symbol.asyncDispose]: app.close }
}

test('web search defaults off and rejects malformed updates', async () => {
  const restore = isolateEnv()
  try {
    using f = fixture()
    await using api = setup(f.home)
    expect(await api.load()).toEqual({ provider: null, credentials: {}, saved: [] })
    expect((await api.send('GET', { auth: false })).status).toBe(401)
    expect((await api.send('PUT', { body: { action: 'disable' }, auth: false })).status).toBe(401)
    const missing = await api.put({ action: 'enable', provider: 'tavily' })
    expect(missing.status).toBe(400)
    expect(await missing.json()).toMatchObject({ error: { code: 'bad_request' } })
    for (const body of [
      { action: 'enable', provider: 'google' },
      { action: 'enable', provider: 'tavily', apiKey: 'has space' },
      { action: 'enable', provider: 'tavily', apiKey: 'x'.repeat(513) },
      { action: 'enable', provider: 'tavily', apiKey: '' },
      { action: 'disable', extra: true },
      { action: 'remove' },
    ]) {
      expect((await api.put(body)).status).toBe(400)
    }
    expect(existsSync(join(f.home, 'web-search.json'))).toBe(false)
    expect(await api.load()).toEqual({ provider: null, credentials: {}, saved: [] })
  } finally {
    restore()
  }
})

test('saving, switching, disabling, removing and restarting keep search credentials private', async () => {
  const restore = isolateEnv()
  try {
    using f = fixture()
    const tavily = `tvly-${crypto.randomUUID()}`
    const exa = `exa-${crypto.randomUUID()}`
    const file = join(f.home, 'web-search.json')
    await using api = setup(f.home)

    const first = await api.put({ action: 'enable', provider: 'tavily', apiKey: tavily })
    expect(first.status).toBe(200)
    expect(webSearchSettingsSchema.parse(await first.json())).toEqual({
      provider: 'tavily',
      credentials: { tavily: 'file' },
      saved: ['tavily'],
    })
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ provider: 'tavily', keys: { tavily } })
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600)

    const settings = new SettingsStore(f.home)
    expect(settings.redact(tavily)).toBe('[redacted]')
    expect(settings.webSearch()).toEqual({
      provider: 'tavily',
      credentials: { tavily: 'file' },
      saved: ['tavily'],
    })
    expect(existsSync(join(f.home, 'auth.json'))).toBe(false)
    expect(JSON.stringify(settings.view())).not.toContain(tavily)

    const second = await api.put({ action: 'enable', provider: 'exa', apiKey: exa })
    expect(second.status).toBe(200)
    expect(webSearchSettingsSchema.parse(await second.json())).toEqual({
      provider: 'exa',
      credentials: { tavily: 'file', exa: 'file' },
      saved: ['tavily', 'exa'],
    })

    const off = await api.put({ action: 'disable' })
    expect(webSearchSettingsSchema.parse(await off.json())).toEqual({
      provider: null,
      credentials: { tavily: 'file', exa: 'file' },
      saved: ['tavily', 'exa'],
    })

    const reused = await api.put({ action: 'enable', provider: 'tavily' })
    expect(webSearchSettingsSchema.parse(await reused.json())).toMatchObject({
      provider: 'tavily',
      credentials: { tavily: 'file' },
    })

    await using restarted = setup(f.home)
    const reloaded = await restarted.load()
    expect(reloaded).toEqual({
      provider: 'tavily',
      credentials: { tavily: 'file', exa: 'file' },
      saved: ['tavily', 'exa'],
    })
    expect(JSON.stringify(reloaded)).not.toContain(tavily)
    const reloadedSettings = new SettingsStore(f.home)
    expect(reloadedSettings.redact(tavily)).toBe('[redacted]')
    expect(reloadedSettings.redact(exa)).toBe('[redacted]')

    const removeExa = await restarted.put({ action: 'remove', provider: 'exa' })
    expect(webSearchSettingsSchema.parse(await removeExa.json())).toEqual({
      provider: 'tavily',
      credentials: { tavily: 'file' },
      saved: ['tavily'],
    })
    const removeTavily = await restarted.put({ action: 'remove', provider: 'tavily' })
    expect(webSearchSettingsSchema.parse(await removeTavily.json())).toEqual({
      provider: null,
      credentials: {},
      saved: [],
    })
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ provider: null, keys: {} })
  } finally {
    restore()
  }
})

test('environment keys take precedence while local copies can be saved, replaced and removed', async () => {
  const restore = isolateEnv()
  try {
    using f = fixture()
    const envKey = `tvly-env-${crypto.randomUUID()}`
    const fileKey = `tvly-file-${crypto.randomUUID()}`
    const replacement = `tvly-next-${crypto.randomUUID()}`
    const file = join(f.home, 'web-search.json')
    await using api = setup(f.home)
    expect((await api.put({ action: 'enable', provider: 'tavily', apiKey: fileKey })).status).toBe(200)

    process.env.TAVILY_API_KEY = envKey
    const view = await api.load()
    expect(view).toEqual({ provider: 'tavily', credentials: { tavily: 'env' }, saved: ['tavily'] })
    expect(JSON.stringify(view)).not.toContain(envKey)

    const replace = await api.put({ action: 'enable', provider: 'tavily', apiKey: replacement })
    expect(replace.status).toBe(200)
    expect(webSearchSettingsSchema.parse(await replace.json())).toEqual({
      provider: 'tavily',
      credentials: { tavily: 'env' },
      saved: ['tavily'],
    })
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ provider: 'tavily', keys: { tavily: replacement } })

    const settings = new SettingsStore(f.home)
    expect(settings.redact(envKey)).toBe('[redacted]')
    expect(settings.redact(replacement)).toBe('[redacted]')

    delete process.env.TAVILY_API_KEY
    expect(await api.load()).toEqual({ provider: 'tavily', credentials: { tavily: 'file' }, saved: ['tavily'] })

    process.env.TAVILY_API_KEY = envKey
    const remove = await api.put({ action: 'remove', provider: 'tavily' })
    expect(webSearchSettingsSchema.parse(await remove.json())).toEqual({
      provider: 'tavily',
      credentials: { tavily: 'env' },
      saved: [],
    })
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ provider: 'tavily', keys: {} })

    await using restarted = setup(f.home)
    const off = await restarted.put({ action: 'disable' })
    expect(webSearchSettingsSchema.parse(await off.json())).toEqual({
      provider: null,
      credentials: { tavily: 'env' },
      saved: [],
    })
    const missing = await restarted.put({ action: 'enable', provider: 'exa' })
    expect(missing.status).toBe(400)
    const resume = await restarted.put({ action: 'enable', provider: 'tavily' })
    expect(webSearchSettingsSchema.parse(await resume.json())).toEqual({
      provider: 'tavily',
      credentials: { tavily: 'env' },
      saved: [],
    })
  } finally {
    restore()
  }
})

test('a damaged or unsafe search file disables search without breaking sessions or being overwritten', async () => {
  const restore = isolateEnv()
  try {
    for (const content of [
      '{',
      '{"provider":"bing","keys":{}}',
      '{"provider":"tavily","keys":{"tavily":"has space"}}',
    ]) {
      using f = fixture()
      const file = join(f.home, 'web-search.json')
      writeFileSync(file, content, { mode: 0o600 })
      const settings = new SettingsStore(f.home)
      expect(() => settings.webSearch()).toThrow(/web-search\.json/)
      const store = await SessionStore.create(
        f.home,
        { cwd: f.cwd, model: f.input.model, approvalMode: 'ask' },
        settings.redact,
      )
      try {
        expect(settings.options(store).getWebSearch()).toBeUndefined()
      } finally {
        store.release()
      }
      await using api = setup(f.home)
      expect((await api.send('GET')).status).toBe(409)
      expect((await api.put({ action: 'enable', provider: 'tavily', apiKey: 'valid-key' })).status).toBe(409)
      expect(readFileSync(file, 'utf8')).toBe(content)
    }

    if (process.platform !== 'win32') {
      using f = fixture()
      const file = join(f.home, 'web-search.json')
      writeFileSync(file, '{"provider":"tavily","keys":{"tavily":"valid-key"}}', { mode: 0o600 })
      chmodSync(file, 0o644)
      const settings = new SettingsStore(f.home)
      expect(() => settings.webSearch()).toThrow(/web-search\.json/)
      await using api = setup(f.home)
      expect((await api.send('GET')).status).toBe(409)
      expect((await api.put({ action: 'enable', provider: 'tavily', apiKey: 'other-key' })).status).toBe(409)
      expect(statSync(file).mode & 0o777).toBe(0o644)
    }

    {
      using f = fixture()
      const target = join(f.home, 'other.json')
      const content = '{"provider":"tavily","keys":{"tavily":"valid-key"}}'
      writeFileSync(target, content, { mode: 0o600 })
      symlinkSync(target, join(f.home, 'web-search.json'))
      const settings = new SettingsStore(f.home)
      expect(() => settings.webSearch()).toThrow(/web-search\.json/)
      await using api = setup(f.home)
      expect((await api.send('GET')).status).toBe(409)
      expect((await api.put({ action: 'enable', provider: 'tavily', apiKey: 'other-key' })).status).toBe(409)
      expect(readFileSync(target, 'utf8')).toBe(content)
    }
  } finally {
    restore()
  }
})

test('the enabled search tool is injected per turn and removed when disabled', async () => {
  const restore = isolateEnv()
  try {
    using f = fixture()
    const key = `exa-${crypto.randomUUID()}`
    const settings = new SettingsStore(f.home, f.provider)
    const store = await SessionStore.create(
      f.home,
      { cwd: f.cwd, model: f.input.model, approvalMode: 'ask' },
      settings.redact,
    )
    try {
      expect(settings.options(store).getWebSearch()).toBeUndefined()
      await settings.updateWebSearch({ action: 'enable', provider: 'exa', apiKey: key })
      const tool = settings.options(store).getWebSearch()
      expect(tool?.name).toBe('web_search')
      expect(tool?.displayName).toBe('web_search (Exa)')
      expect(tool?.readOnly).toBe(false)
      expect(tool?.description).toContain('via Exa')
      expect(settings.redact(key)).toBe('[redacted]')
      await settings.updateWebSearch({ action: 'disable' })
      expect(settings.options(store).getWebSearch()).toBeUndefined()
      await settings.updateWebSearch({ action: 'remove', provider: 'exa' })
    } finally {
      store.release()
    }
  } finally {
    restore()
  }
})

test('a Hub session searches with the saved key, journals no key, and drops the tool after disabling', async () => {
  const restore = isolateEnv()
  const key = `tvly-${crypto.randomUUID()}`
  let searches = 0
  const web: { fetch: (url: string | URL | Request, init?: RequestInit) => Promise<Response> } = globalThis
  const mock = spyOn(web, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input)
    if (url !== 'https://api.tavily.com/search') throw new Error(`Unexpected request to ${url}`)
    searches++
    expect(init?.method).toBe('POST')
    expect(init?.redirect).toBe('error')
    expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${key}`)
    expect(JSON.parse(String(init?.body))).toMatchObject({ query: 'agentshell news', max_results: 5 })
    return Response.json({
      results: [
        {
          title: 'AgentShell release',
          url: 'https://example.org/release',
          content: `Leaked ${key} should be redacted`,
        },
      ],
    })
  })
  try {
    using f = fixture([
      { toolCalls: [{ name: 'web_search', input: { query: 'agentshell news' } }] },
      { text: 'answered' },
      { text: 'plain' },
    ])
    writeFileSync(join(f.home, 'config.json'), JSON.stringify({ approvalMode: 'auto' }))
    const settings = new SettingsStore(f.home, f.provider)
    await settings.updateWebSearch({ action: 'enable', provider: 'tavily', apiKey: key })
    const hub = new Hub(f.home, crypto.randomUUID(), f.provider)
    try {
      const { id } = await hub.create({ cwd: f.cwd, model: f.input.model })
      const session = hub.get(id)
      session.send('latest news')
      expect(await session.settled).toBe('done')
      expect(searches).toBe(1)
      expect(f.provider.requests[0]?.tools.map((tool) => tool.name)).toContain('web_search')
      expect(f.provider.requests[0]?.tools.find((tool) => tool.name === 'web_search')?.description).toContain('Tavily')
      const dir = join(f.home, 'sessions', id)
      const transcript = readFileSync(join(dir, 'transcript.json'), 'utf8')
      const journal = readFileSync(join(dir, 'journal.jsonl'), 'utf8')
      expect(transcript).toContain('Untrusted web results from Tavily')
      expect(transcript).toContain('https://example.org/release')
      expect(transcript).toContain('Leaked [redacted] should be redacted')
      expect(transcript).not.toContain(key)
      expect(journal).not.toContain(key)

      await hub.settings.updateWebSearch({ action: 'disable' })
      session.send('no search')
      expect(await session.settled).toBe('done')
      expect(f.provider.requests[2]?.tools.map((tool) => tool.name)).not.toContain('web_search')
    } finally {
      await hub.close()
    }
  } finally {
    mock.mockRestore()
    restore()
  }
})

test('ask mode requires a fresh approval for every web search even when remember is requested', async () => {
  const restore = isolateEnv()
  const key = `exa-${crypto.randomUUID()}`
  try {
    using f = fixture([
      {
        toolCalls: [
          { name: 'web_search', input: { query: 'first' } },
          { name: 'web_search', input: { query: 'second' } },
        ],
      },
      { text: 'done' },
    ])
    const queries: string[] = []
    const tool = webSearchTool(
      'exa',
      key,
      (value) => value.replaceAll(key, '[redacted]'),
      async (url, options) => {
        expect(url).toBe('https://api.exa.ai/search')
        queries.push(JSON.parse(String(options.body)).query)
        return Response.json({
          results: [{ title: 'Source', url: 'https://example.org/source', content: `snippet ${key}` }],
        })
      },
    )
    const store = await SessionStore.create(f.home, {
      cwd: f.cwd,
      model: f.input.model,
      approvalMode: 'ask',
    })
    type ApprovalEvent = Extract<WireEvent, { type: 'approval_request' }>
    const approvals: ApprovalEvent[] = []
    const waiting: Array<(event: ApprovalEvent) => void> = []
    const queue: ApprovalEvent[] = []
    const nextApproval = () => {
      const ready = queue.shift()
      if (ready) return Promise.resolve(ready)
      return new Promise<ApprovalEvent>((resolve) => waiting.push(resolve))
    }
    const session = new SessionController(store, {
      provider: f.provider,
      contextWindow: f.input.deps.contextWindow,
      getWebSearch: () => tool,
      onEvent(event) {
        if (event.type !== 'approval_request') return
        approvals.push(event)
        const resolve = waiting.shift()
        if (resolve) resolve(event)
        else queue.push(event)
      },
    })
    session.send('search twice')
    const first = await nextApproval()
    expect(first).toMatchObject({
      type: 'approval_request',
      name: 'web_search',
      description: 'web_search (Exa)',
      input: { query: 'first' },
    })
    session.approve(first.callId, 'allow', true)
    const second = await nextApproval()
    expect(second).toMatchObject({
      name: 'web_search',
      description: 'web_search (Exa)',
      input: { query: 'second' },
    })
    expect(second.callId).not.toBe(first.callId)
    session.approve(second.callId, 'allow', true)
    expect(await session.settled).toBe('done')
    expect(queries).toEqual(['first', 'second'])
    expect(approvals).toHaveLength(2)
    expect(store.allowedTools.has('web_search')).toBe(false)
    const results = (f.provider.requests[1]?.messages.flatMap((message) => message.parts) ?? []).filter(
      (part) => part.type === 'tool_result',
    )
    expect(results).toHaveLength(2)
    expect(results.map((part) => part.output).join('\n')).toContain('snippet [redacted]')
    expect(results.map((part) => part.output).join('\n')).not.toContain(key)
    expect(readFileSync(join(store.dir, 'journal.jsonl'), 'utf8')).not.toContain(key)
    await session.destroy()
  } finally {
    restore()
  }
})
