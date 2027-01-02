import { expect, test } from 'bun:test'
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Hub } from '../../src/server/hub'
import { WorkspaceLock } from '../../src/server/workspace-lock'
import { fixture } from '../agent/fixture'

test('workspace leases reject overlapping roots and preserve independent projects; stale Undo is invalidated', () => {
  using f = fixture()
  const child = join(f.cwd, 'nested')
  const other = join(f.root, 'other')
  mkdirSync(child)
  mkdirSync(other)
  const parent = new WorkspaceLock(f.home, f.cwd)
  const nested = new WorkspaceLock(f.home, child)
  const separate = new WorkspaceLock(f.home, other)
  const lease = parent.acquire()
  try {
    lease.mark('parent', 1)
    expect(() => nested.acquire()).toThrow()
    const independent = separate.acquire()
    independent.mark('other', 1)
    independent.release()
  } finally {
    lease.release()
  }
  expect(parent.canUndo('parent', 1)).toBe(true)
  const second = nested.acquire()
  second.mark('child', 1)
  second.release()
  expect(new WorkspaceLock(f.home, f.cwd).canUndo('parent', 1)).toBe(false)
  expect(nested.canUndo('child', 1)).toBe(true)
  expect(separate.canUndo('other', 1)).toBe(true)
})

test('a separate process cannot write while a lease is held, and a dead owner is recoverable', async () => {
  using f = fixture()
  const code = `
    import { WorkspaceLock } from './src/server/workspace-lock'
    const lease = new WorkspaceLock(process.env.TEST_HOME!, process.env.TEST_CWD!).acquire()
    lease.mark('child', 1)
    console.log('locked')
    await Bun.sleep(30_000)
  `
  const proc = Bun.spawn([process.execPath, '-e', code], {
    cwd: join(import.meta.dir, '../..'),
    env: { ...process.env, TEST_HOME: f.home, TEST_CWD: f.cwd },
    stdout: 'pipe',
    stderr: 'pipe',
  })
  try {
    const reader = proc.stdout.getReader()
    const result = await reader.read()
    reader.releaseLock()
    expect(new TextDecoder().decode(result.value)).toContain('locked')
    expect(() => new WorkspaceLock(f.home, f.cwd).acquire()).toThrow()
  } finally {
    proc.kill()
    await proc.exited
  }
  const recovered = new WorkspaceLock(f.home, f.cwd).acquire()
  recovered.mark('parent', 2)
  recovered.release()
  expect(new WorkspaceLock(f.home, f.cwd).canUndo('parent', 2)).toBe(true)
})

test('shared Bot threads reject overlapping sends, then stale Undo after a later turn and restart', async () => {
  const gate = Promise.withResolvers<void>()
  using f = fixture([
    { toolCalls: [{ name: 'write', input: { path: 'one.txt', content: 'one' } }] },
    { text: 'first', wait: gate.promise },
    { toolCalls: [{ name: 'write', input: { path: 'two.txt', content: 'two' } }] },
    { text: 'second' },
  ])
  writeFileSync(join(f.home, 'config.json'), JSON.stringify({ approvalMode: 'auto', defaultModel: f.input.model }))
  const hub = new Hub(f.home, crypto.randomUUID(), f.provider)
  const first = await hub.create({ bot: 'Shared' })
  const second = await hub.create({ bot: 'Shared' })
  const a = hub.get(first.id)
  const b = hub.get(second.id)
  try {
    a.send('first')
    expect(() => b.send('second')).toThrow(/workspace/)
    await expect(b.undo()).rejects.toMatchObject({ code: 'session_busy' })
    gate.resolve()
    expect(await a.settled).toBe('done')
    expect(a.state().undoAvailable).toBe(true)
    b.send('second')
    expect(await b.settled).toBe('done')
    expect(a.state().undoAvailable).toBe(false)
    await expect(a.undo()).rejects.toMatchObject({ code: 'conflict' })
    expect(readFileSync(join(first.cwd, 'two.txt'), 'utf8')).toBe('two')
    await hub.close()
    const reopened = new Hub(f.home, crypto.randomUUID(), f.provider)
    try {
      await expect(reopened.get(first.id).undo()).rejects.toMatchObject({ code: 'conflict' })
      expect(await reopened.get(second.id).undo()).toMatchObject({ removed: ['two.txt'] })
      expect(readFileSync(join(first.cwd, 'one.txt'), 'utf8')).toBe('one')
    } finally {
      await reopened.close()
    }
  } finally {
    gate.resolve()
    await hub.close()
  }
})

test('leases canonicalize symlinked roots and report a busy workspace to every caller', () => {
  using f = fixture()
  symlinkSync(f.root, join(f.root, 'alias'))
  const real = new WorkspaceLock(f.home, f.cwd)
  const linked = new WorkspaceLock(f.home, join(f.root, 'alias', 'work'))
  const lease = real.acquire()
  try {
    lease.mark('thread-a', 1)
    let busy: unknown
    try {
      linked.acquire()
    } catch (error) {
      busy = error
    }
    expect(busy).toMatchObject({ code: 'session_busy', message: expect.stringContaining('this workspace') })
  } finally {
    lease.release()
  }
  expect(linked.canUndo('thread-a', 1)).toBe(true)
  // A workspace that vanished on disk is an API conflict, not a raw filesystem error.
  let gone: unknown
  try {
    new WorkspaceLock(f.home, join(f.root, 'missing')).acquire()
  } catch (error) {
    gone = error
  }
  expect(gone).toMatchObject({ code: 'conflict', message: expect.stringContaining('no longer available') })
})

test('losing the registry record stops mark but never blocks release', () => {
  using f = fixture()
  const lock = new WorkspaceLock(f.home, f.cwd)
  const lease = lock.acquire()
  rmSync(join(f.home, 'workspace-locks.json'))
  expect(() => lease.mark('thread-a', 1)).toThrow('Workspace lock was lost.')
  expect(() => lease.release()).not.toThrow()
  const next = lock.acquire()
  next.release()
})

test('creating a thread inside a busy workspace skips its baseline without disturbing the running thread', async () => {
  const gate = Promise.withResolvers<void>()
  using f = fixture([
    { toolCalls: [{ name: 'write', input: { path: 'one.txt', content: 'one' } }] },
    { text: 'first', wait: gate.promise },
  ])
  writeFileSync(join(f.home, 'config.json'), JSON.stringify({ approvalMode: 'auto', defaultModel: f.input.model }))
  const hub = new Hub(f.home, crypto.randomUUID(), f.provider)
  try {
    const first = await hub.create({ bot: 'Shared' })
    const running = hub.get(first.id)
    running.send('first')
    const late = await hub.create({ bot: 'Shared' })
    expect(late.busy).toBe(false)
    expect(hub.get(late.id).state().undoAvailable).toBe(false)
    gate.resolve()
    expect(await running.settled).toBe('done')
    expect(running.state().undoAvailable).toBe(true)
  } finally {
    gate.resolve()
    await hub.close()
  }
})

test('a checkpoint without an ownership record cannot be undone', () => {
  using f = fixture()
  const lock = new WorkspaceLock(f.home, f.cwd)
  const lease = lock.acquire()
  try {
    lease.mark('thread-a', 3)
    expect(lock.canUndo('thread-a', 3)).toBe(true)
    expect(lock.canUndo('thread-a', 2)).toBe(false)
    expect(lock.canUndo('thread-b', 3)).toBe(false)
  } finally {
    lease.release()
  }
})

test.if(process.platform !== 'linux')('workspace roots compare case-insensitively outside Linux', () => {
  using f = fixture()
  const upper = new WorkspaceLock(f.home, f.cwd.toUpperCase())
  const lease = upper.acquire()
  try {
    expect(() => new WorkspaceLock(f.home, f.cwd).acquire()).toThrow()
  } finally {
    lease.release()
  }
})
