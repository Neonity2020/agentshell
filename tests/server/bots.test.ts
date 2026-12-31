import { expect, test } from 'bun:test'
import { existsSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Hub } from '../../src/server/hub'
import { preview } from '../../src/server/paths'
import { listBots } from '../../src/server/store'
import { createSessionSchema, DEFAULT_BOT, sessionOpenSchema } from '../../src/shared/protocol'
import { fixture } from '../agent/fixture'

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
    writeFileSync(join(cwd, 'notes.txt'), 'second')
    expect(await second.undo()).toEqual({ restored: ['notes.txt'], removed: [] })
    await hub.delete(first.id)
    await hub.delete(next.id)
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
  writeFileSync(join(f.home, 'config.json'), JSON.stringify({ approvalMode: 'auto' }))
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
