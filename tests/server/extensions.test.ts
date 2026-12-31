import { expect, test } from 'bun:test'
import { readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createApp } from '../../src/server/app'
import { extensionsSchema, type McpServer, mcpServerSchema } from '../../src/shared/protocol'
import { fixture } from '../agent/fixture'

function setup(home: string) {
  const token = crypto.randomUUID()
  const app = createApp({ home, token, version: 'test', staticDir: null, extraOrigins: [] })
  app.setPort(45100)
  const request = (data?: unknown, testConnection = false, auth = true) => {
    const host = '127.0.0.1:45100'
    return app.fetch(
      new Request(`http://${host}/api/extensions${testConnection ? '/test' : ''}`, {
        method: testConnection ? 'POST' : data === undefined ? 'GET' : 'PUT',
        body: JSON.stringify(data),
        headers: { host, authorization: auth ? `Bearer ${token}` : '', 'content-type': 'application/json' },
      }),
    )
  }
  const load = async () => extensionsSchema.parse(await (await request()).json())
  return { request, load, [Symbol.asyncDispose]: app.close }
}
const server: McpServer = {
  name: 'demo',
  transport: 'stdio',
  command: process.execPath,
  args: [join(import.meta.dir, '../agent/mcp-fixture.ts')],
  enabled: false,
  env: [],
}
const source = '---\r\nname: unit-tests\r\ndescription: >\r\n  Check\r\n  coverage\r\n---\r\nRun tests.'
test('extensions are private, versioned and round-trip across app restarts', async () => {
  using f = fixture()
  await using api = setup(f.home)
  const config = { revision: (await api.load()).revision, servers: [server], skills: [{ source, enabled: true }] }
  expect((await api.request(undefined, false, false)).status).toBe(401)
  expect((await api.request(config, false, false)).status).toBe(401)
  expect((await api.request(server, true, false)).status).toBe(401)
  const saves = await Promise.all([api.request(config), api.request(config)])
  expect(saves.map((res) => res.status).sort()).toEqual([200, 409])
  await using fresh = setup(f.home)
  const saved = await fresh.load()
  expect(saved.servers).toEqual([server])
  expect(saved.skills).toEqual([{ name: 'unit-tests', description: 'Check coverage', enabled: true, source }])
  if (process.platform !== 'win32') expect(statSync(join(f.home, 'extensions.json')).mode & 0o777).toBe(0o600)
  const probe = await fresh.request(server, true)
  expect(await probe.json()).toEqual({ tools: ['echo', 'echo.second'] })
  expect((await fresh.load()).revision).toBe(saved.revision)
  expect((await fresh.request({ revision: saved.revision, servers: [], skills: [] })).status).toBe(200)
  expect(await api.load()).toMatchObject({ servers: [], skills: [] })
}, 15000)

test('reject malformed or duplicate imports, unsafe endpoints and stale updates without overwriting settings', async () => {
  using f = fixture()
  await using api = setup(f.home)
  const original = await api.load()
  for (const text of [
    'incomplete',
    '---\nname: bad--name\ndescription: valid\n---\ncontent',
    '---\nname: ok\ndescription: test\n---\n',
    '---\ninvalid: [\n---\nignore',
  ]) {
    expect((await api.request({ ...original, skills: [{ source: text, enabled: true }] })).status).toBe(400)
  }
  expect((await api.request({ ...original, servers: [server, server] })).status).toBe(409)
  const skill = { source, enabled: true }
  expect((await api.request({ ...original, skills: [skill, skill] })).status).toBe(409)
  for (const url of [
    'file:///local',
    'http://example.invalid',
    'https://user@example.invalid',
    'https://example.invalid?value=1',
  ]) {
    expect(mcpServerSchema.safeParse({ name: 'a', transport: 'http', enabled: true, url }).success).toBe(false)
  }
  expect(mcpServerSchema.safeParse({ ...server, env: ['AGENTSHELL_HOME'] }).success).toBe(false)
  expect(await api.load()).toEqual(original)
  const path = join(f.home, 'extensions.json')
  writeFileSync(path, '{broken', { mode: 0o600 })
  expect((await api.request()).status).toBe(409)
  expect((await api.request(original)).status).toBe(409)
  expect(readFileSync(path, 'utf8')).toBe('{broken')
})
