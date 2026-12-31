import { expect, spyOn, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { readExtensions, saveExtensions } from '../../src/server/extensions'
import { Hub } from '../../src/server/hub'
import type { McpServer } from '../../src/shared/protocol'
import { fixture } from './fixture'

const local: McpServer = {
  name: 'local',
  transport: 'stdio',
  command: process.execPath,
  args: [join(import.meta.dir, 'mcp-fixture.ts')],
  env: [],
  enabled: true,
}
const source = '---\nname: review\ndescription: Review code\n---\nExamine the invariants.'
const echo = 'mcp__local__echo'

async function enable(f: ReturnType<typeof fixture>, servers: McpServer[] = []) {
  f.input.deps.extensions = () => readExtensions(f.home)
  return saveExtensions(f.home, {
    revision: readExtensions(f.home).revision,
    servers,
    skills: [{ source, enabled: true }],
  })
}

test('MCP tools are per-turn, schema-checked, individually approved and isolated from failed servers', async () => {
  using f = fixture([
    { toolCalls: ['deny', 'go', 'fail'].map((text) => ({ name: echo, input: { text } })) },
    { toolCalls: [{ name: echo, input: { text: 42 } }] },
    { text: 'done' },
  ])
  await enable(f, [
    local,
    { ...local, name: 'missing', env: ['MCP_TEST_MISSING_ENV'] },
    { ...local, name: 'off', enabled: false },
  ])
  f.input.approvalMode = 'ask'
  f.input.deps.allowedTools = new Set([echo])
  let approvals = 0
  f.input.requestApproval = async () => ++approvals > 1
  expect(await f.run()).toMatchObject({ status: 'done', failures: 3 })
  expect(approvals).toBe(3)
  const request = f.provider.requests[0]
  expect(request?.system).toContain('MCP server unavailable: missing')
  const names = request?.tools.map((tool) => tool.name)
  expect(names).toContain('bash')
  expect(names?.filter((name) => name.startsWith('mcp__'))).toHaveLength(2)
  expect(names?.every((name) => /^[a-zA-Z0-9_-]{1,64}$/.test(name))).toBe(true)
  expect(request?.tools.find((tool) => tool.name === echo)?.parameters).toMatchObject({ required: ['text'] })
  expect(f.input.tools.some((tool) => tool.name === echo)).toBe(false)
  const ends = f.events.filter((e) => e.type === 'tool_end')
  expect(ends.map((e) => e.status)).toEqual(['denied', 'ok', 'error', 'invalid_input'])
  expect(ends[1]?.output).toBe('go')
  expect(f.provider.requests[1]?.messages.at(-1)?.parts[1]).toMatchObject({ type: 'tool_result', output: 'go' })
}, 15000)

test('interrupt closes a pending stdio tool and pairs its result', async () => {
  using f = fixture([{ toolCalls: [{ name: echo, input: { text: 'wait' } }] }])
  await enable(f, [local])
  const running = f.run()
  for (let n = 0; n < 500 && !existsSync(join(f.cwd, 'started')); n++) await Bun.sleep(10)
  f.abort.abort()
  expect(await running).toMatchObject({ status: 'interrupted' })
  expect(existsSync(join(f.cwd, 'started'))).toBe(true)
  expect(f.input.transcript.at(-1)?.parts[0]).toMatchObject({ type: 'tool_result', status: 'interrupted' })
}, 15000)

test('a session loads skills on demand, honors explicit selection and refreshes settings between turns', async () => {
  using f = fixture([
    { toolCalls: [{ name: 'load_skill', input: { name: 'review' } }] },
    { text: 'done' },
    { text: 'explicit' },
    { text: 'off' },
  ])
  const settings = await enable(f)
  const hub = new Hub(f.home, crypto.randomUUID(), f.provider)
  try {
    const { id } = await hub.create({ cwd: f.cwd, model: f.input.model })
    const session = hub.get(id)
    session.send('please review')
    expect(await session.settled).toBe('done')
    const [first, second] = f.provider.requests
    expect(first?.tools.find((t) => t.name === 'load_skill')?.description).toContain('Review code')
    expect(JSON.stringify(first)).not.toContain('Examine the invariants.')
    expect(second?.messages.at(-1)?.parts[0]).toMatchObject({ type: 'tool_result', output: source })
    session.send('Use $review.')
    expect(await session.settled).toBe('done')
    expect(f.provider.requests[2]?.system).toContain('Examine the invariants.')
    await saveExtensions(f.home, { revision: settings.revision, servers: [], skills: [{ source, enabled: false }] })
    session.send('$review')
    expect(await session.settled).toBe('done')
    expect(f.provider.requests[3]?.system).not.toContain('Examine the invariants.')
    expect(f.provider.requests[3]?.tools.map((t) => t.name)).not.toContain('load_skill')
  } finally {
    await hub.close()
  }
}, 15000)

test('Streamable HTTP uses a scoped credential, returns structured results and terminates its session offline', async () => {
  using f = fixture([{ toolCalls: [{ name: 'mcp__remote__lookup', input: {} }] }, { text: 'done' }])
  const key = `MCP_OFFLINE_${crypto.randomUUID().replaceAll('-', '')}`
  process.env[key] = crypto.randomUUID()
  const methods: string[] = []
  const previous = globalThis.fetch
  const web: { fetch: (url: string | URL | Request, init?: RequestInit) => Promise<Response> } = globalThis
  const mock = spyOn(web, 'fetch').mockImplementation(async (url, init) => {
    expect(String(url)).toBe('https://example.invalid/mcp')
    expect(new Headers(init?.headers).get('authorization') === `Bearer ${process.env[key]}`).toBe(true)
    if (init?.method === 'GET') return new Response(null, { status: 405 })
    if (init?.method === 'DELETE') {
      methods.push('delete')
      return new Response(null, { status: 204 })
    }
    const { id, method, params } = JSON.parse(String(init?.body))
    methods.push(method)
    if (method === 'notifications/initialized') return new Response(null, { status: 202 })
    const result =
      method === 'initialize'
        ? {
            protocolVersion: params.protocolVersion,
            capabilities: { tools: {} },
            serverInfo: { name: 'offline', version: '1' },
          }
        : method === 'tools/list'
          ? { tools: [{ name: 'lookup', inputSchema: { type: 'object' } }] }
          : { content: [], structuredContent: { message: 'done', value: process.env[key] } }
    return Response.json({ jsonrpc: '2.0', id, result }, { headers: { 'mcp-session-id': 'session' } })
  })
  try {
    await enable(f, [
      { name: 'remote', transport: 'http', url: 'https://example.invalid/mcp', bearerEnv: key, enabled: true },
    ])
    expect(await f.run()).toMatchObject({ status: 'done', failures: 0 })
    expect(methods).toEqual(['initialize', 'notifications/initialized', 'tools/list', 'tools/call', 'delete'])
    expect(f.events.find((e) => e.type === 'tool_end')?.output).toBe('{"message":"done","value":"[redacted]"}')
  } finally {
    mock.mockRestore()
    globalThis.fetch = previous
    delete process.env[key]
  }
})
