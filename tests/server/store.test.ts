import { expect, test } from 'bun:test'
import { appendFileSync, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { SessionController } from '../../src/server/controller'
import { SessionStore } from '../../src/server/store'
import { transcriptSchema } from '../../src/shared/protocol'
import { fixture } from '../agent/fixture'

function create(f: ReturnType<typeof fixture>) {
  return SessionStore.create(f.home, { cwd: f.cwd, model: f.input.model, approvalMode: 'ask' })
}

test('another Bun process cannot take a live lock, a dead owner is replaced and release removes its lock', async () => {
  using f = fixture()
  const store = await create(f)
  const lock = join(store.dir, '.state', 'server.lock')
  const driver = `
    import { SessionStore } from './src/server/store'
    try {
      const store=SessionStore.load(process.env.AGENTSHELL_HOME,process.argv[1])
      process.exit(0)
    } catch (error) {
      process.exit(error.code==='session_busy'?2:1)
    }`
  const child = () =>
    Bun.spawn([process.execPath, '-e', driver, '--', store.meta.id], {
      cwd: join(import.meta.dir, '../..'),
      env: { ...process.env, AGENTSHELL_HOME: f.home },
    })
  if (process.platform !== 'win32') expect(statSync(lock).mode & 0o777).toBe(0o600)
  expect(await child().exited).toBe(2)
  store.release()
  const other = child()
  expect(await other.exited).toBe(0)
  expect(JSON.parse(readFileSync(lock, 'utf8')).pid).toBe(other.pid)
  const reopened = SessionStore.load(f.home, store.meta.id)
  expect(JSON.parse(readFileSync(lock, 'utf8')).pid).toBe(process.pid)
  reopened.release()
  expect(existsSync(lock)).toBe(false)
})

test('truncated final journal record is isolated from future appends without altering older bytes', async () => {
  using f = fixture()
  const store = await create(f)
  store.append(1, 123, 'user', { text: 'first' })
  const path = join(store.dir, 'journal.jsonl')
  appendFileSync(path, '{"kind":"assist')
  const original = readFileSync(path, 'utf8')
  store.release()
  const loaded = SessionStore.load(f.home, store.meta.id)
  loaded.append(1, 456, 'assistant', { text: 'second' })
  expect(readFileSync(path, 'utf8').startsWith(original)).toBe(true)
  expect(loaded.records()).toEqual([
    { ts: 123, turn: 1, kind: 'user', text: 'first' },
    { ts: 456, turn: 1, kind: 'assistant', text: 'second' },
  ])
  loaded.release()
})

test('old M1 metadata restores usage and opens only the last 1000 events with independent virtual seq', async () => {
  using f = fixture()
  const store = await create(f)
  for (let i = 0; i < 1002; i++) store.append(1, i, 'user', { text: String(i) })
  store.append(1, 2000, 'turn_end', {
    status: 'done',
    durationMs: 40,
    commands: 0,
    failures: 0,
    usage: { inputTokens: 9, outputTokens: 2 },
  })
  store.saveState({ ...store.state, turn: 1, seq: 2345, lastContextTokens: 11, status: 'done' })
  store.release()
  const loaded = SessionStore.load(f.home, store.meta.id)
  const session = new SessionController(loaded, { provider: f.provider, contextWindow: 1000 })
  const open = session.open()
  expect(open.history).toHaveLength(1000)
  expect(open.history[0]).toMatchObject({ type: 'user', text: '3', seq: 1 })
  expect(open.history.at(-1)).toMatchObject({ type: 'turn_end', seq: 1000 })
  expect(open.seq).toBe(2345)
  expect(open.state.usage).toMatchObject({ inputTokens: 9, outputTokens: 2 })
  await session.destroy()
})

test('a restart closes outstanding tool calls in order and marks the interrupted turn exactly once', async () => {
  using f = fixture()
  const store = await create(f)
  const call = {
    type: 'tool_call',
    name: 'write',
    callId: 'a',
    input: {},
    providerData: { fake: { reason: 'opaque' } },
  }
  const path = join(store.dir, 'transcript.json')
  writeFileSync(
    path,
    JSON.stringify([
      { role: 'assistant', parts: [call, { ...call, callId: 'b' }] },
      { role: 'user', parts: [{ type: 'tool_result', name: 'write', callId: 'b', isError: false, output: 'done' }] },
    ]),
  )
  store.saveState({ ...store.state, seq: 15, turn: 1, status: 'running' })
  store.append(1, 123, 'tool_call', { callId: 'a', tool: 'write', args: {} })
  store.append(1, 124, 'tool_result', {
    callId: 'b',
    tool: 'write',
    status: 'ok',
    output: 'done',
    isError: false,
    durationMs: 1,
  })
  store.release()
  for (let i = 0; i < 2; i++) {
    const loaded = SessionStore.load(f.home, store.meta.id)
    expect(loaded.state).toMatchObject({ status: 'interrupted', turn: 1, seq: 15 })
    expect(loaded.records().filter((r) => r.kind === 'turn_end')).toMatchObject([
      { status: 'interrupted', commands: 2, failures: 1 },
    ])
    expect(loaded.records().filter((r) => r.kind === 'tool_result')).toHaveLength(2)
    const transcript = transcriptSchema.parse(JSON.parse(readFileSync(path, 'utf8')))
    expect(transcript.at(-1)?.parts).toMatchObject([
      { callId: 'a', isError: true, status: 'interrupted' },
      { callId: 'b', output: 'done' },
    ])
    expect(transcript[0]?.parts[0]).toMatchObject({ providerData: call.providerData })
    loaded.release()
  }
})
test('a read-only or released store cannot append records, replace metadata or trash a session', async () => {
  using f = fixture()
  const store = await create(f)
  const reader = SessionStore.load(f.home, store.meta.id, undefined, true)
  expect(reader.records()).toEqual([])
  expect(() => reader.append(1, 123, 'interrupt', {})).toThrow('Another process')
  expect(() => reader.saveState(reader.state)).toThrow('Another process')
  expect(() => reader.trash()).toThrow('Another process')
  store.release()
  expect(() => store.append(1, 123, 'interrupt', {})).toThrow('Another process')
})

test('restart preserves compaction usage and closes only the last unfinished use of a repeated ID', async () => {
  using f = fixture()
  const store = await create(f)
  const model = f.input.model
  store.saveState({ ...store.state, turn: 1, status: 'running', lastContextTokens: 800 })
  store.append(1, 1, 'model_call', { model, status: 'ok', inputTokens: 800, outputTokens: 10, latencyMs: 1 })
  store.append(1, 2, 'tool_call', { callId: 'same', tool: 'read', args: {} })
  store.append(1, 3, 'tool_result', {
    callId: 'same',
    tool: 'read',
    output: 'ok',
    isError: false,
    status: 'ok',
    durationMs: 1,
  })
  store.append(1, 5, 'model_call', {
    model,
    purpose: 'compaction',
    status: 'ok',
    inputTokens: 640,
    outputTokens: 2,
    latencyMs: 1,
  })
  store.append(1, 6, 'compaction', { beforeTokens: 810, afterTokens: 215, windowTokens: 1000 })
  store.append(1, 7, 'model_call', { model, status: 'ok', inputTokens: 215, outputTokens: 8, latencyMs: 1 })
  store.append(1, 8, 'tool_call', { callId: 'same', tool: 'edit', args: {} })
  store.release()
  for (let i = 0; i < 2; i++) {
    const loaded = SessionStore.load(f.home, store.meta.id)
    expect(loaded.state).toMatchObject({
      status: 'interrupted',
      lastContextTokens: 223,
      usage: { inputTokens: 1655, outputTokens: 20 },
    })
    expect(loaded.records().filter((r) => r.kind === 'tool_result')).toMatchObject([
      { tool: 'read', status: 'ok' },
      { tool: 'edit', status: 'interrupted' },
    ])
    expect(loaded.records().at(-1)).toMatchObject({ kind: 'turn_end', status: 'interrupted', commands: 2, failures: 1 })
    loaded.release()
  }
})

test('restart recovers in-flight model_call costs once and restores legacy metadata costs from the journal', async () => {
  using f = fixture()
  const store = await create(f)
  const model = f.input.model
  store.append(1, 1, 'model_call', {
    model,
    status: 'ok',
    inputTokens: 10,
    outputTokens: 5,
    costUsd: 0.1,
    latencyMs: 1,
  })
  store.append(1, 2, 'turn_end', {
    status: 'done',
    durationMs: 1,
    commands: 0,
    failures: 0,
    usage: { inputTokens: 10, outputTokens: 5 },
  })
  store.saveState({
    ...store.state,
    turn: 2,
    status: 'running',
    totalCostUsd: 0.1,
    usage: { inputTokens: 10, outputTokens: 5, cachedTokens: 0, costUsd: 0.1 },
  })
  store.append(2, 3, 'model_call', {
    model,
    status: 'ok',
    inputTokens: 20,
    outputTokens: 5,
    costUsd: 0.2,
    latencyMs: 1,
  })
  store.append(2, 4, 'model_call', {
    model,
    status: 'aborted',
    inputTokens: 5,
    outputTokens: 0,
    costUsd: 0.05,
    latencyMs: 1,
  })
  store.release()
  for (let i = 0; i < 2; i++) {
    const loaded = SessionStore.load(f.home, store.meta.id)
    expect(loaded.state.status).toBe('interrupted')
    expect(loaded.state.totalCostUsd).toBeCloseTo(0.35, 10)
    expect(loaded.state.usage?.costUsd).toBeCloseTo(0.35, 10)
    loaded.release()
  }

  const legacy = await create(f)
  legacy.append(1, 1, 'model_call', {
    model,
    status: 'ok',
    inputTokens: 100,
    outputTokens: 20,
    costUsd: 0.42,
    latencyMs: 1,
  })
  legacy.saveState({ turn: 1, seq: 1, status: 'done', lastContextTokens: 120, totalCostUsd: 0 })
  legacy.release()
  const reopened = SessionStore.load(f.home, legacy.meta.id)
  expect(reopened.state.usage?.costUsd).toBeCloseTo(0.42, 10)
  reopened.release()
})
