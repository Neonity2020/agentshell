import { expect, test } from 'bun:test'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { ProviderError } from '../../src/agent/types'
import { createApp } from '../../src/server/app'
import { Hub } from '../../src/server/hub'
import { preview } from '../../src/server/paths'
import { SettingsStore } from '../../src/server/settings'
import { listBots } from '../../src/server/store'
import { createSessionSchema, DEFAULT_BOT, emptyPersona, sessionOpenSchema } from '../../src/shared/protocol'
import { fixture } from '../agent/fixture'

const persona = { role: '写作教练', style: '言简意赅', instructions: '先给示例。\n保留专有名词。' }

test('authenticated bot settings validate, persist, and clear a persona without creating a chat', async () => {
  using f = fixture()
  const token = crypto.randomUUID()
  const app = createApp({ home: f.home, token, version: 'test', extraOrigins: [], staticDir: null })
  app.setPort(9000)
  const host = '127.0.0.1:9000'
  const origin = `http://${host}`
  const url = '/api/settings?bot=Cafe%CC%81'
  const call = (path: string, body?: unknown) =>
    app.fetch(
      new Request(origin + path, {
        method: body ? 'PUT' : 'GET',
        headers: { host, authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    )
  try {
    expect((await app.fetch(new Request(origin + url, { headers: { host } }))).status).toBe(401)
    expect(await (await call(url)).json()).toEqual(emptyPersona)
    expect(listBots(f.home)).toEqual([])
    for (const query of ['?bot=', '?bot=../x', '?bot=A&bot=B', '?bot=A&other=B'])
      expect((await call(`/api/settings${query}`, persona)).status).toBe(400)
    for (const patch of [
      { role: 'x'.repeat(121) },
      { style: 'x'.repeat(241) },
      { instructions: 'x'.repeat(4001) },
      { role: 'two\nlines' },
      { style: 'two\u2028lines' },
      { instructions: 'x\0y' },
      { approvalMode: 'auto' },
      { role: 1 },
      { instructions: token },
    ])
      expect((await call(url, { ...persona, ...patch })).status).toBe(400)
    expect((await call('/api/settings', persona)).status).toBe(400)
    expect(listBots(f.home)).toEqual([])
    expect(await (await call(url, { ...persona, role: `  ${persona.role}  ` })).json()).toEqual(persona)
    expect(await (await call('/api/settings?bot=Caf%C3%A9')).json()).toEqual(persona)
    expect(await (await call('/api/sessions')).json()).toEqual({ sessions: [], bots: ['Café'] })
    expect(await (await call('/api/settings')).text()).not.toContain(persona.role)
    expect(await (await call('/api/settings?bot=Default')).json()).toEqual(emptyPersona)
    const file = join(f.home, 'bot-personas.json')
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600)
    expect(new SettingsStore(f.home).persona('Café')).toEqual(persona)
    expect(await (await call(url, emptyPersona)).json()).toEqual(emptyPersona)
    expect(readFileSync(file, 'utf8')).not.toContain(persona.role)
    expect(listBots(f.home)).toEqual(['Café'])
  } finally {
    await app.close()
  }
})

test('unreadable personas are never overwritten and simultaneous saves retain both bots', async () => {
  using f = fixture()
  const settings = new SettingsStore(f.home)
  const path = join(f.home, 'bot-personas.json')
  writeFileSync(path, '{', { mode: 0o600 })
  expect(() => settings.persona('A')).toThrow(/bot-personas/)
  await expect(settings.setPersona('A', persona)).rejects.toMatchObject({ code: 'conflict' })
  expect(readFileSync(path, 'utf8')).toBe('{')
  writeFileSync(path, '[]')
  if (process.platform !== 'win32') {
    chmodSync(path, 0o644)
    await expect(settings.setPersona('A', persona)).rejects.toMatchObject({ code: 'conflict' })
  }
  unlinkSync(path)
  const other = join(f.root, 'other.json')
  writeFileSync(other, '[]', { mode: 0o600 })
  symlinkSync(other, path)
  await expect(settings.setPersona('A', persona)).rejects.toMatchObject({ code: 'conflict' })
  expect(readFileSync(other, 'utf8')).toBe('[]')
  unlinkSync(path)
  const second = { ...emptyPersona, style: 'Concise' }
  await Promise.all([settings.setPersona('A', persona), settings.setPersona('B', second)])
  expect(settings.persona('A')).toEqual(persona)
  expect(settings.persona('B')).toEqual(second)
})

test('edits during a checkpoint apply to the queued turn, not the active one', async () => {
  using f = fixture([{ text: 'first' }, { text: 'second' }])
  const hub = new Hub(f.home, crypto.randomUUID(), f.provider)
  try {
    const session = hub.get((await hub.create({})).id)
    const checkpoint = session.checkpoint.bind(session)
    session.checkpoint = async (turn) => {
      if (turn === 1) await hub.settings.setPersona(DEFAULT_BOT, persona)
      await checkpoint(turn)
    }
    session.send('first')
    session.send('later', [], 'queue')
    expect(await session.settled).toBe('done')
    expect(f.provider.requests[0]?.system).not.toContain(persona.role)
    expect(f.provider.requests[1]?.system).toContain(persona.role)
  } finally {
    await hub.close()
  }
})

test('an unreadable persona preserves the request and history without contacting the model', async () => {
  using f = fixture([{ text: 'recovered' }])
  const hub = new Hub(f.home, crypto.randomUUID(), f.provider)
  const path = join(f.home, 'bot-personas.json')
  try {
    const { id } = await hub.create({})
    writeFileSync(path, '{', { mode: 0o600 })
    const session = hub.get(id)
    session.send('keep this message')
    expect(await session.settled).toBe('error')
    expect(f.provider.requests).toHaveLength(0)
    await hub.close()
    const reopened = hub.get(id)
    expect(reopened.state().lastError).toContain('bot-personas.json')
    expect(reopened.open().history).toContainEqual(expect.objectContaining({ type: 'user', text: 'keep this message' }))
    writeFileSync(path, '[]')
    reopened.send('continue')
    expect(await reopened.settled).toBe('done')
  } finally {
    await hub.close()
  }
})

test('a persona stays fixed through retries and tools and never enters projects or history', async () => {
  using f = fixture([
    { error: new ProviderError('busy', { retryable: true, retryAfterMs: 1 }) },
    { toolCalls: [{ name: 'glob', input: { pattern: '*' } }] },
    ...Array.from({ length: 6 }, () => ({ text: 'ok' })),
  ])
  const hub = new Hub(f.home, crypto.randomUUID(), f.provider)
  const bot = 'Luna'
  try {
    const { id } = await hub.create({ bot })
    const current = hub.get(id)
    await hub.settings.setPersona(bot, persona)
    const updated = { ...emptyPersona, role: '代码评审员' }
    const stream = f.provider.stream
    f.provider.stream = async function* (request) {
      if (!f.provider.requests.length) await hub.settings.setPersona(bot, updated)
      yield* stream(request)
    }
    current.send('first')
    expect(await current.settled).toBe('done')
    for (const req of f.provider.requests) {
      expect(req.system).toContain(persona.role)
      expect(req.system).toContain(persona.instructions)
      expect(JSON.stringify(req.messages)).not.toContain(persona.role)
    }
    expect(f.provider.requests).toHaveLength(3)
    expect(JSON.stringify(hub.open(id))).not.toContain(persona.role)
    for (const file of ['session.json', 'transcript.json', 'journal.jsonl'])
      expect(readFileSync(join(current.dir, file), 'utf8')).not.toContain(persona.role)
    const send = async (sessionId: string) => {
      const session = hub.get(sessionId)
      session.send('continue')
      expect(await session.settled).toBe('done')
      return f.provider.requests.at(-1)?.system
    }
    expect(await send(id)).toContain(updated.role)
    await hub.close()
    expect(await send((await hub.create({ bot })).id)).toContain(updated.role)
    expect(await send((await hub.create({})).id)).not.toContain('Bot persona')
    expect(await send((await hub.create({ cwd: f.cwd })).id)).not.toContain('Bot persona')
    await hub.settings.setPersona(bot, emptyPersona)
    expect(await send(id)).not.toContain('Bot persona')
  } finally {
    await hub.close()
  }
})

test('new conversations share only the selected bot’s files across restarts and deletion', async () => {
  using f = fixture([
    { toolCalls: [{ name: 'write', input: { path: 'notes.txt', content: 'first' } }] },
    { text: 'done' },
    { toolCalls: [{ name: 'read', input: { path: 'notes.txt' } }] },
    { text: 'read' },
  ])
  writeFileSync(join(f.home, 'config.json'), JSON.stringify({ approvalMode: 'auto', defaultModel: f.input.model }))
  const hub = new Hub(f.home, crypto.randomUUID(), f.provider)
  const bot = '笔记 Bot'
  const cwd = join(f.home, 'bots', bot)
  try {
    const first = await hub.create({ bot })
    expect(first).toMatchObject({ bot, cwd })
    if (process.platform !== 'win32') expect(statSync(cwd).mode & 0o777).toBe(0o700)
    const session = hub.get(first.id)
    session.send('Write a private note')
    expect(await session.settled).toBe('done')
    expect(f.provider.requests[0]?.system).toContain(cwd)
    expect((await session.changes()).files.map((file) => file.path)).toEqual(['notes.txt'])
    expect(await session.diff('notes.txt')).toContain('+first')
    expect(existsSync(join(f.cwd, 'notes.txt'))).toBe(false)
    await hub.close()
    expect(hub.list({ limit: 1, archived: '0' })[0]).toMatchObject({ bot, cwd })
    expect(sessionOpenSchema.parse(hub.open(first.id)).state).toMatchObject({ bot, cwd, undoAvailable: true })
    const next = await hub.create({ bot })
    expect(next.id).not.toBe(first.id)
    expect(next.cwd).toBe(cwd)
    const second = hub.get(next.id)
    expect(second.open().history).toEqual([])
    expect(await (await preview(second.store, 'notes.txt')).text()).toBe('first')
    second.send('Read the note')
    expect(await second.settled).toBe('done')
    expect(JSON.stringify(f.provider.requests[2]?.messages)).not.toContain('Write a private note')
    expect(f.provider.requests[3]?.messages.at(-1)?.parts[0]).toMatchObject({ type: 'tool_result', isError: false })
    await hub.settings.setPersona(bot, persona)
    writeFileSync(join(cwd, 'notes.txt'), 'second')
    expect(await second.undo()).toEqual({ restored: ['notes.txt'], removed: [] })
    await hub.delete(first.id)
    await hub.delete(next.id)
    expect(hub.settings.persona(bot)).toEqual(persona)
    expect(listBots(f.home)).toEqual([bot])
    expect(readFileSync(join(cwd, 'notes.txt'), 'utf8')).toBe('first')
    expect((await hub.create({ bot })).cwd).toBe(cwd)
  } finally {
    await hub.close()
  }
})

test('default, named bots and explicit projects stay separate', async () => {
  using f = fixture()
  const hub = new Hub(f.home, crypto.randomUUID(), f.provider)
  try {
    const first = await hub.create({})
    expect(first).toMatchObject({ bot: DEFAULT_BOT, cwd: join(f.home, 'bots', DEFAULT_BOT) })
    expect((await hub.create({ bot: DEFAULT_BOT })).cwd).toBe(first.cwd)
    const other = await hub.create({ bot: 'Atlas' })
    writeFileSync(join(first.cwd, 'a.txt'), 'one')
    expect(existsSync(join(other.cwd, 'a.txt'))).toBe(false)
    await expect(preview(hub.get(other.id).store, join(first.cwd, 'a.txt'))).rejects.toMatchObject({
      code: 'forbidden',
    })
    const project = await hub.create({ cwd: f.cwd })
    expect(project.bot).toBeUndefined()
    expect(project.cwd).toBe(f.cwd)
    await expect(hub.create({ cwd: first.cwd })).rejects.toMatchObject({ code: 'bad_request' })
    await hub.close()
    expect(hub.open(project.id).state.cwd).toBe(f.cwd)
    expect(hub.open(project.id).state.bot).toBeUndefined()
  } finally {
    await hub.close()
  }
})

test('a new bot cannot claim the built-in Default directory under a different spelling', async () => {
  using f = fixture()
  const hub = new Hub(f.home, crypto.randomUUID(), f.provider)
  try {
    const lower = hub.create({ bot: 'default' })
    if (existsSync(join(f.root, 'HOME'))) await expect(lower).rejects.toMatchObject({ code: 'conflict' })
    else expect((await lower).bot).toBe('default')
    expect((await hub.create({})).bot).toBe(DEFAULT_BOT)
  } finally {
    await hub.close()
  }
})

test('the picker only lists directories that open under their normalized name', () => {
  using f = fixture()
  const root = join(f.home, 'bots')
  mkdirSync(root)
  mkdirSync(join(root, ' Notes '))
  mkdirSync(join(root, 'Notes'))
  mkdirSync(join(root, 'Cafe\u0301'))
  expect(listBots(f.home)).toEqual(['Notes'])
})

test('bot selection rejects invalid names, ambiguous requests and linked directories', async () => {
  using f = fixture()
  for (const bot of ['', ' ', '../foo', 'a/b', 'a\\b', '.', '..', 'a'.repeat(49)])
    expect(createSessionSchema.safeParse({ bot }).success).toBe(false)
  expect(createSessionSchema.safeParse({ cwd: f.cwd, bot: 'Atlas' }).success).toBe(false)
  expect(createSessionSchema.parse({ bot: '  Cafe\u0301  ' })).toEqual({ bot: 'Café' })
  const hub = new Hub(f.home, crypto.randomUUID(), f.provider)
  try {
    const first = await hub.create({})
    symlinkSync(first.cwd, join(f.home, 'bots', 'Alias'))
    await expect(hub.create({ bot: 'Alias' })).rejects.toThrow()
    expect(listBots(f.home)).toEqual([DEFAULT_BOT])
  } finally {
    await hub.close()
  }
})

test('a bot inside a project does not pick up the enclosing repository or its instructions', async () => {
  // pwd -W prints a Windows path under Git Bash; it is ignored on POSIX shells.
  const command = 'pwd; pwd -W 2>/dev/null; if git rev-parse --show-toplevel 2>/dev/null; then exit 1; fi'
  using f = fixture([
    { toolCalls: [{ name: 'bash', input: { command, description: 'Check working directory' } }] },
    { text: 'done' },
  ])
  expect(Bun.spawnSync(['git', 'init', '-q'], { cwd: f.root }).exitCode).toBe(0)
  writeFileSync(join(f.root, 'AGENTS.md'), 'parent project rules')
  writeFileSync(join(f.home, 'AGENTS.md'), 'global rules')
  writeFileSync(
    join(f.home, 'config.json'),
    JSON.stringify({ approvalMode: 'auto', workspaceShell: { [join(f.home, 'bots', DEFAULT_BOT)]: 'full' } }),
  )
  const hub = new Hub(join(f.rawRoot, 'home'), crypto.randomUUID(), f.provider)
  try {
    const { id, cwd } = await hub.create({})
    writeFileSync(join(cwd, 'AGENTS.md'), 'bot rules')
    const session = hub.get(id)
    session.send('Check')
    expect(await session.settled).toBe('done')
    const context = JSON.stringify(f.provider.requests[0]?.messages)
    expect(context).toContain('global rules')
    expect(context).toContain('bot rules')
    expect(context).not.toContain('parent project rules')
    expect(context).toContain('git: not a git repository')
    const result = f.provider.requests[1]?.messages.at(-1)?.parts[0]
    const normal = (value: string) => value.replaceAll('\\', '/').toLowerCase()
    expect(result?.type === 'tool_result' && !result.isError && normal(result.output).includes(normal(cwd))).toBe(true)
    await hub.close()
    expect(hub.open(id).state.cwd).toBe(cwd)
  } finally {
    await hub.close()
  }
})
