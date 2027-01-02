import { expect, test } from 'bun:test'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { type ModelStreamEvent, ProviderError } from '../../src/agent/types'
import { createRedactor } from '../../src/server/auth'
import { RING_MAX, SessionController } from '../../src/server/controller'
import { SettingsStore } from '../../src/server/settings'
import { SessionStore } from '../../src/server/store'
import { transcriptSchema, type WireEvent } from '../../src/shared/protocol'
import { fixture } from '../agent/fixture'

async function controller(f: ReturnType<typeof fixture>, listener?: (e: WireEvent) => void) {
  const store = await SessionStore.create(f.home, { model: f.input.model, cwd: f.cwd, approvalMode: 'ask' })
  const events: WireEvent[] = []
  const session = new SessionController(store, {
    provider: f.provider,
    contextWindow: f.input.deps.contextWindow,
    requestApproval: f.input.requestApproval,
    onEvent(event) {
      events.push(event)
      listener?.(event)
    },
  })
  return { store, session, events }
}
const toolCalls = [{ name: 'read', input: { path: 'missing' } }]
const images = [{ path: 'attachments/test.png', mediaType: 'image/png' }]

test('busy steer reaches the next step, follow-up waits until the turn is finished', async () => {
  using f = fixture([{ toolCalls }, { text: 'done' }, { text: 'again' }])
  const { session, events } = await controller(f, (e) => {
    if (e.type === 'tool_start') {
      session.send('later', [], 'queue')
      session.send('steer', images)
    }
  })
  session.send('first')
  expect(await session.settled).toBe('done')
  expect(events.filter((e) => e.type === 'user' && !e.queued).map((e) => e.type === 'user' && e.text)).toEqual([
    'first',
    'steer',
    'later',
  ])
  expect(f.provider.requests[1]?.messages.at(-1)?.parts[1]).toMatchObject(images[0] ?? {})
  expect(events.filter((e) => e.type === 'model_call').map((e) => e.turn)).toEqual([1, 1, 2])
  expect(events.map((e) => e.seq)).toEqual(events.map((_, i) => i + 1))
  expect(session.followups).toHaveLength(0)
})

test('late steer and follow-up dispatch in arrival order after done', async () => {
  using f = fixture([{ text: 'one' }, { text: 'two' }, { text: 'three' }])
  const { session, events } = await controller(f, (e) => {
    if (e.type === 'text' && e.delta === 'one') {
      session.send('second')
      session.send('third', [], 'queue')
    }
  })
  session.send('first')
  await session.settled
  expect(events.filter((e) => e.type === 'model_call').map((e) => e.turn)).toEqual([1, 2, 3])
  expect(
    events
      .filter((e) => e.type === 'user')
      .filter((e) => !e.queued)
      .map((e) => e.text),
  ).toEqual(['first', 'second', 'third'])
})

test('an error leaves undelivered requests queued instead of retrying them', async () => {
  using f = fixture([{ error: new Error('stopped') }])
  const { session } = await controller(f, (e) => {
    if (e.type === 'model_call') {
      session.send('hold')
      session.send('hold too', [], 'queue')
    }
  })
  session.send('first')
  expect(await session.settled).toBe('error')
  expect(session.busy).toBe(false)
  expect(session.followups.map((e) => e.text)).toEqual(['hold', 'hold too'])
  expect(f.provider.requests).toHaveLength(1)
})

test('a turn longer than 50 tool steps finishes as one done turn and a late steer starts the next', async () => {
  const steps = Array.from({ length: 55 }, (_, i) => ({
    toolCalls: [{ name: 'glob', input: { pattern: `file-${i}*.txt` } }],
  }))
  using f = fixture([...steps, { text: 'finished' }, { text: 'again' }])
  let modelCalls = 0
  const { session, events } = await controller(f, (e) => {
    if (e.type === 'model_call' && ++modelCalls === 56) session.send('continue')
  })
  session.send('first')
  expect(await session.settled).toBe('done')
  expect(await session.settled).toBe('done')
  expect(events.filter((e) => e.type === 'turn_end').map((e) => e.status)).toEqual(['done', 'done'])
  expect(events.filter((e) => e.type === 'model_call').map((e) => e.turn)).toEqual([...Array(56).fill(1), 2])
  expect(f.provider.requests.at(-1)?.messages.at(-1)?.parts).toEqual([{ type: 'text', text: 'continue' }])
})

test('maxCostUsd stops the turn before the next model call and the next turn starts with a fresh budget', async () => {
  const model = { provider: 'fake', id: 'main' }
  // 1000 input tokens at $60/M = $0.06 per call, so one tool step already exceeds a $0.05 limit.
  const pricing = { 'fake/main': { inputPerM: 60, outputPerM: 0 } }
  using f = fixture([
    { toolCalls, usage: { inputTokens: 1000, outputTokens: 0 } },
    { text: 'never requested' },
    { text: 'again', usage: { inputTokens: 1000, outputTokens: 0 } },
  ])
  const store = await SessionStore.create(f.home, { model, cwd: f.cwd, approvalMode: 'ask' })
  const session = new SessionController(store, {
    provider: f.provider,
    contextWindow: 200000,
    pricing,
    maxCostUsd: 0.05,
  })
  try {
    session.send('first')
    expect(await session.settled).toBe('error')
    expect(f.provider.requests).toHaveLength(1)
    expect(session.state().usage.costUsd).toBeCloseTo(0.06, 10)
    expect(store.records()).toContainEqual(expect.objectContaining({ kind: 'error', code: 'stopped' }))
    const events = session.open().history
    expect(events.filter((e) => e.type === 'error')).toMatchObject([
      { code: 'stopped', message: expect.stringContaining('maxCostUsd=$0.05') },
    ])
    expect(events.filter((e) => e.type === 'turn_end').map((e) => e.status)).toEqual(['error'])
    session.send('second')
    expect(await session.settled).toBe('done')
    expect(f.provider.requests).toHaveLength(2)
  } finally {
    await session.destroy()
  }
})

test('a pending steer can trigger compaction without being consumed when a failed summary exhausts the budget', async () => {
  const usage = { inputTokens: 1000, outputTokens: 0 }
  using f = fixture([
    { text: 'a' },
    { text: 'b' },
    { toolCalls },
    { usage, error: new Error('summary failed') },
    { text: 'unexpected main call' },
  ])
  const store = await SessionStore.create(f.home, { model: f.input.model, cwd: f.cwd, approvalMode: 'ask' })
  const steer = 'x'.repeat(3200)
  const session = new SessionController(store, {
    provider: f.provider,
    contextWindow: 1000,
    maxCostUsd: 0.05,
    pricing: { 'fake/scripted': { inputPerM: 60 } },
    onEvent(event) {
      if (event.type === 'tool_start') session.send(steer)
    },
  })
  try {
    for (const text of ['first', 'second']) {
      session.send(text)
      expect(await session.settled).toBe('done')
    }
    session.send('third')
    expect(await session.settled).toBe('error')
    expect(f.provider.requests).toHaveLength(4)
    expect(session.followups.map((e) => e.text)).toEqual([steer])
    expect(JSON.stringify(store.transcript)).not.toContain(steer)
    expect(session.state().usage.costUsd).toBeCloseTo(0.06, 10)
    expect(session.state().lastError).toContain('maxCostUsd')
    expect(
      store
        .records()
        .filter((r) => r.kind === 'model_call')
        .at(-1),
    ).toMatchObject({
      purpose: 'compaction',
      status: 'error',
      ...usage,
    })
  } finally {
    await session.destroy()
  }
})

test('configured failure limit persists stopped error, leaves queued work and resets on next turn', async () => {
  using f = fixture([{ toolCalls }, { toolCalls }, { text: 'done' }])
  writeFileSync(join(f.home, 'config.json'), JSON.stringify({ runLimits: { maxFailures: 1 } }))
  const settings = new SettingsStore(f.home, f.provider)
  const store = await SessionStore.create(f.home, { model: f.input.model, cwd: f.cwd, approvalMode: 'ask' })
  let queued = false
  const session = new SessionController(store, {
    ...settings.options(store),
    onEvent(event) {
      if (event.type === 'tool_start' && !queued) {
        queued = true
        session.send('keep steer')
        session.send('keep followup', [], 'queue')
      }
    },
  })
  try {
    expect(settings.options(store).runLimits).toEqual({ maxFailures: 1 })
    expect('runLimits' in settings.view()).toBe(false)
    session.send('first')
    expect(await session.settled).toBe('error')
    expect(session.busy).toBe(false)
    expect(session.followups.map((e) => e.text)).toEqual(['keep steer', 'keep followup'])
    expect(f.provider.requests).toHaveLength(1)
    expect(store.records()).toContainEqual(expect.objectContaining({ kind: 'error', code: 'stopped' }))
    for (const entry of session.followups) session.unqueue(entry.queueId)
    // The same failed read can be tried in a new turn and will independently reach its own allowance.
    session.send('try again')
    expect(await session.settled).toBe('error')
    expect(f.provider.requests).toHaveLength(2)
    session.send('new turn')
    expect(await session.settled).toBe('done')
    expect(f.provider.requests).toHaveLength(3)
    expect(
      session
        .open()
        .history.filter((e) => e.type === 'turn_end')
        .map((e) => e.status),
    ).toEqual(['error', 'error', 'done'])
  } finally {
    await session.destroy()
  }
})

test('a new message sent from interrupted turn_end starts immediately and saves after the old turn', async () => {
  using f = fixture([{ text: 'partial' }, { text: 'done' }])
  const { session, store, events } = await controller(f, (e) => {
    if (e.type === 'text' && e.delta === 'partial') session.interrupt()
    if (e.type === 'turn_end' && e.status === 'interrupted') session.send('new request')
  })
  session.send('first')
  expect(await session.settled).toBe('interrupted')
  expect(await session.settled).toBe('done')
  expect(events.filter((e) => e.type === 'user')).toMatchObject([
    { text: 'first', queued: false, n: 1 },
    { text: 'new request', queued: false, n: 2 },
  ])
  expect(JSON.parse(readFileSync(join(store.dir, '.state/meta.json'), 'utf8'))).toMatchObject({
    status: 'done',
    turn: 2,
    seq: session.seq,
  })
})

test('approval wait keeps a valid saved transcript and interrupt returns all messages in order', async () => {
  using f = fixture([{ toolCalls: [{ name: 'write', input: { path: 'new', content: 'ok' } }, ...toolCalls] }])
  const pending = Promise.withResolvers<boolean>()
  const ready = Promise.withResolvers<void>()
  f.input.requestApproval = () => {
    ready.resolve()
    return pending.promise
  }
  const { session, events, store } = await controller(f)
  const load = () => transcriptSchema.parse(JSON.parse(readFileSync(join(store.dir, 'transcript.json'), 'utf8')))
  session.send('first')
  await ready.promise
  expect(load()).toHaveLength(1)
  session.send('follow', images, 'queue')
  session.send('steer')
  session.interrupt()
  session.interrupt()
  expect(await session.settled).toBe('interrupted')
  expect(load().at(-1)?.parts).toMatchObject([{ status: 'interrupted' }, { status: 'interrupted' }])
  expect(events.at(-1)).toMatchObject({ type: 'turn_end', giveBack: [{ text: 'follow', images }, { text: 'steer' }] })
  expect(events.filter((e) => e.type === 'returned')).toHaveLength(2)
  expect(session.followups).toHaveLength(0)
  expect(session.stopping).toBe(false)
})

test('valid disk edits reload before the next turn and malformed edits are never overwritten', async () => {
  using f = fixture([{ text: 'one' }, { text: 'two' }])
  const { store, session } = await controller(f)
  session.send('first')
  await session.settled
  const file = join(store.dir, 'transcript.json')
  const disk = [{ role: 'user', parts: [{ type: 'text', text: 'changed' }] }]
  writeFileSync(file, JSON.stringify(disk))
  session.send('second')
  await session.settled
  expect(f.provider.requests[1]?.messages[0]?.parts.at(-1)).toEqual({ type: 'text', text: 'changed' })
  writeFileSync(file, '[')
  session.send('third')
  expect(await session.settled).toBe('error')
  expect(JSON.parse(readFileSync(join(store.dir, '.state/meta.json'), 'utf8')).status).toBe('error')
  expect(readFileSync(file, 'utf8')).toBe('[')
  expect(f.provider.requests).toHaveLength(2)
})

test('retry uses edits made during backoff and refuses a malformed transcript', async () => {
  const error = new ProviderError('busy', { retryable: true, retryAfterMs: 1 })
  using f = fixture([{ error }, { text: 'ok' }, { error }, { text: 'never sent' }])
  let data = JSON.stringify([{ role: 'user', parts: [{ type: 'text', text: 'updated' }] }])
  const { session, store } = await controller(f, (e) => {
    if (e.type === 'retry') writeFileSync(join(store.dir, 'transcript.json'), data)
  })
  session.send('original')
  expect(await session.settled).toBe('done')
  const messages = f.provider.requests[1]?.messages
  expect(messages).toHaveLength(1)
  expect(messages?.[0]?.parts.at(-1)).toEqual({ type: 'text', text: 'updated' })
  data = '['
  session.send('second')
  expect(await session.settled).toBe('error')
  expect(f.provider.requests).toHaveLength(3)
  expect(readFileSync(join(store.dir, 'transcript.json'), 'utf8')).toBe(data)
})

test('journal filters provider credentials, query tickets and structured auth fields', async () => {
  using f = fixture()
  const name = 'AGENTSHELL_TEST_CREDENTIAL'
  const value = crypto.randomUUID()
  const other = crypto.randomUUID()
  const original = process.env[name]
  try {
    process.env[name] = value
    const store = await SessionStore.create(
      f.home,
      { cwd: f.cwd, model: f.input.model, approvalMode: 'ask' },
      createRedactor(name),
    )
    store.append(1, Date.now(), 'error', { message: `provider ${value} ?ticket=${other}&page=2` })
    store.append(1, Date.now(), 'tool_call', {
      tool: 'read',
      callId: 't',
      args: { headers: { authorization: other, 'x-api-key': other }, status: value, kind: value, decision: value },
    })
    const data = readFileSync(join(store.dir, 'journal.jsonl'), 'utf8')
    expect(data.includes(value) || data.includes(other)).toBe(false)
    expect(data.match(/\[redacted\]/g)).toHaveLength(7)
    expect(data).toContain('&page=2')
  } finally {
    if (original === undefined) delete process.env[name]
    else process.env[name] = original
  }
})
test('hello never consumes seq and a new turn during replay stays strictly after the captured boundary', async () => {
  using f = fixture([{ text: 'first' }, { text: 'second' }])
  const { session, events } = await controller(f)
  session.send('one')
  await session.settled
  const seq = session.seq
  const stream = session.events(seq - 3)
  const hello = await stream.next()
  expect(hello.value).toMatchObject({ type: 'hello', resumed: true, seq })
  expect(session.seq).toBe(seq)
  session.send('two')
  await session.settled
  const expected = events.slice(seq - 3)
  for (const event of expected) expect((await stream.next()).value).toEqual(event)
  await stream.return(undefined)
  const stop = new AbortController()
  const current = session.events(session.seq, stop.signal)
  expect((await current.next()).value).toMatchObject({ type: 'hello', seq: session.seq, resumed: true })
  const pending = current.next()
  stop.abort()
  expect((await pending).done).toBe(true)
  expect(events.some((e) => e.type === 'hello')).toBe(false)
})

test('overflow, future cursor and exact ring boundary choose the right source without losing partial text', async () => {
  using f = fixture([
    {
      events: [
        ...Array.from({ length: RING_MAX + 5 }, () => ({ type: 'text_delta', text: 'a' }) satisfies ModelStreamEvent),
        { type: 'done', stopReason: 'end_turn' },
      ],
    },
  ])
  const { session } = await controller(f)
  session.send('one')
  await session.settled
  const boundary = session.seq - RING_MAX
  expect(boundary).toBeGreaterThan(0)
  for (const after of [boundary - 1, session.seq + 1]) {
    const stream = session.events(after)
    const hello = (await stream.next()).value
    expect(hello).toMatchObject({ type: 'hello', resumed: false, seq: session.seq, snapshot: { seq: session.seq } })
    if (hello && hello.type === 'hello')
      expect(hello.snapshot?.history.find((e) => e.type === 'text')).toMatchObject({ delta: 'a'.repeat(RING_MAX + 5) })
    await stream.return(undefined)
  }
  const stream = session.events(boundary)
  expect((await stream.next()).value).toMatchObject({ type: 'hello', resumed: true, seq: session.seq })
  expect((await stream.next()).value).toMatchObject({ type: 'text', seq: boundary + 1 })
  await stream.return(undefined)
})

test('history replays all durable live facts with local sequence numbers and no provider metadata', async () => {
  using f = fixture([
    {
      text: 'before',
      reasoning: 'think',
      providerData: { fake: { signature: 'opaque' } },
      toolCalls,
      usage: { inputTokens: 5, outputTokens: 3 },
    },
    { text: 'after' },
  ])
  const { session, events } = await controller(f)
  session.send('run')
  await session.settled
  const { history, seq } = session.open()
  const facts = events.filter((e) => !['title', 'queue_changed', 'block_end', 'model_call'].includes(e.type))
  const payload = ({ seq, at, ...event }: WireEvent) => {
    expect(at).toBeGreaterThan(0)
    expect(seq).toBeGreaterThan(0)
    if (event.type === 'text' || event.type === 'reasoning') return { ...event, replay: true }
    return event
  }
  expect(history.map(payload)).toEqual(facts.map(payload))
  expect(history.map((e) => e.seq)).toEqual(history.map((_, i) => i + 1))
  expect(seq).toBeGreaterThan(history.length)
  expect(JSON.stringify(history)).not.toContain('opaque')
})

test('unqueue from an idle failed turn persists its sequence before reopen', async () => {
  using f = fixture([{ error: new Error('failed') }])
  const { session, store } = await controller(f)
  session.send('go')
  const { queueId } = session.send('cancel me', [], 'queue')
  await session.settled
  expect(session.state()).toMatchObject({ busy: false, phase: 'idle', lastError: 'failed', followups: [{ queueId }] })
  if (!queueId) throw new Error('Missing queue ID.')
  expect(session.unqueue(queueId).followups).toHaveLength(0)
  expect(store.state.seq).toBe(session.seq)
  expect(store.state.status).toBe('error')
})
test('a failed journal write still ends the stream turn and discards the uncommitted step before retry', async () => {
  using f = fixture([{ text: 'cannot save' }, { text: 'saved' }])
  const { session, store, events } = await controller(f)
  const append = store.append.bind(store)
  store.append = (turn, at, kind, fields) => {
    if (kind === 'assistant') throw new Error('write unavailable')
    append(turn, at, kind, fields)
  }
  session.send('first')
  expect(await session.settled).toBe('error')
  expect(events.at(-1)).toMatchObject({ type: 'turn_end', status: 'error' })
  expect(session.state()).toMatchObject({ phase: 'idle', busy: false })
  expect(session.open().history.some((event) => event.type === 'text')).toBe(false)
  store.append = append
  session.send('try again')
  expect(await session.settled).toBe('done')
  expect(f.provider.requests[1]?.messages.some((message) => message.role === 'assistant')).toBe(false)
  expect(events.map((e) => e.seq)).toEqual(events.map((_, i) => i + 1))
})

test('prior usage triggers compaction across turns and replay keeps the divider, context and original history', async () => {
  using f = fixture([
    { text: 'answer' },
    { text: 'second', usage: { inputTokens: 750, outputTokens: 1 } },
    { text: 'brief', usage: { inputTokens: 300, outputTokens: 4 } },
    { text: 'third', usage: { inputTokens: 12, outputTokens: 1 } },
  ])
  f.input.deps.contextWindow = 1000
  const { session, store, events } = await controller(f)
  for (const text of ['original', 'next', 'another']) {
    session.send(text)
    expect(await session.settled).toBe('done')
  }
  expect(store.records().filter((r) => r.kind === 'model_call' && r.purpose === 'compaction')).toMatchObject([
    { status: 'ok', inputTokens: 300, outputTokens: 4, model: f.input.model },
  ])
  const compacted = events.findIndex((e) => e.type === 'compaction')
  expect(events[compacted]).toMatchObject({ beforeTokens: 751 })
  expect(events[compacted + 1]).toMatchObject({ type: 'context', windowTokens: 1000 })
  const { history, state } = session.open()
  expect(state.context).toEqual({ usedTokens: 13, windowTokens: 1000 })
  const replay = history.findIndex((e) => e.type === 'compaction')
  expect(history[replay]).toMatchObject({ beforeTokens: 751 })
  expect(history[replay + 1]).toMatchObject({ type: 'context', windowTokens: 1000 })
  expect(history.at(-1)).toMatchObject({ usage: { inputTokens: 312, outputTokens: 5 } })
  expect(JSON.stringify(history)).toContain('original')
  expect(JSON.stringify(history)).not.toContain('brief')
  expect(JSON.parse(readFileSync(join(store.dir, 'transcript.json'), 'utf8'))[0].parts[0].text).toContain('brief')
  await session.destroy()
})

test('a failed summary keeps the full transcript and reports failure only until the next turn', async () => {
  using f = fixture([
    { text: 'a' },
    { text: 'b' },
    { error: new Error('private') },
    { text: 'c' },
    { text: 'short' },
    { text: 'd' },
  ])
  f.input.deps.contextWindow = 1
  const { session, store } = await controller(f)
  for (const text of ['first', 'second', 'third']) {
    session.send(text)
    expect(await session.settled).toBe('done')
  }
  expect(store.transcript).toHaveLength(6)
  expect(session.open().state).toMatchObject({ compactionFailed: true, lastError: null })
  expect(store.state.compactionFailed).toBe(true)
  expect(JSON.stringify(store.records())).not.toContain('private')
  session.send('fourth')
  expect(await session.settled).toBe('done')
  expect(session.state().compactionFailed).toBeFalsy()
  expect(store.records().filter((r) => r.kind === 'compaction')).toHaveLength(1)
  await session.destroy()
})

test('controller journals per-call costUsd across turns and compaction and persists totalCostUsd', async () => {
  const model = { provider: 'fake', id: 'main' }
  const compactionModel = { provider: 'fake', id: 'summary' }
  const pricing = {
    'fake/main': { inputPerM: 2, outputPerM: 10, cachedPerM: 0.5 },
    'fake/summary': { inputPerM: 1, outputPerM: 4, cachedPerM: 0.2 },
  }
  using f = fixture([
    { text: 'a', usage: { inputTokens: 200, outputTokens: 50 } },
    { text: 'b', usage: { inputTokens: 750, outputTokens: 100 } },
    { text: 'brief', usage: { inputTokens: 300, outputTokens: 50, cachedTokens: 100 } },
    { text: 'c', usage: { inputTokens: 100, outputTokens: 20, cachedTokens: 40 } },
  ])
  const store = await SessionStore.create(f.home, { model, cwd: f.cwd, approvalMode: 'ask' })
  const session = new SessionController(store, {
    provider: f.provider,
    contextWindow: 1000,
    compactionModel,
    compactionProvider: f.provider,
    pricing,
  })
  try {
    for (const text of ['original', 'next', 'another']) {
      session.send(text)
      expect(await session.settled).toBe('done')
    }
    const calls = store.records().filter((r) => r.kind === 'model_call')
    expect(calls).toHaveLength(4)
    expect(calls[0]?.costUsd).toBeCloseTo(0.0009, 10)
    expect(calls[1]?.costUsd).toBeCloseTo(0.0025, 10)
    expect(calls[2]).toMatchObject({ model: compactionModel, purpose: 'compaction' })
    expect(calls[2]?.costUsd).toBeCloseTo(0.00042, 10)
    expect(calls[3]?.costUsd).toBeCloseTo(0.00034, 10)
    expect(session.state().usage.costUsd).toBeCloseTo(0.00416, 10)
    expect(session.open().session.costUsd).toBeCloseTo(0.00416, 10)
    expect(JSON.parse(readFileSync(join(store.dir, '.state/meta.json'), 'utf8')).totalCostUsd).toBeCloseTo(0.00416, 10)
  } finally {
    await session.destroy()
  }
})

test('governed timeout during approval releases the workspace and retains pending messages', async () => {
  using f = fixture([{ toolCalls: [{ name: 'write', input: { path: 'never', content: 'no' } }] }, { text: 'done' }])
  const store = await SessionStore.create(f.home, { model: f.input.model, cwd: f.cwd, approvalMode: 'ask' })
  const session = new SessionController(store, {
    provider: f.provider,
    contextWindow: 200000,
    runLimits: { maxDurationSec: 1 },
    onEvent(event) {
      if (event.type === 'approval_request') session.send('pending')
    },
  })
  try {
    session.send('first')
    expect(await session.settled).toBe('error')
    expect(session.busy).toBe(false)
    expect(session.followups.map((e) => e.text)).toEqual(['pending'])
    expect(session.state().phase).toBe('idle')
    expect(store.records()).toContainEqual(expect.objectContaining({ kind: 'error', code: 'stopped' }))
    expect(
      transcriptSchema.parse(JSON.parse(readFileSync(join(store.dir, 'transcript.json'), 'utf8'))).at(-1)?.parts,
    ).toMatchObject([{ status: 'interrupted', output: expect.stringContaining('maxDurationSec=1') }])
    for (const entry of session.followups) session.unqueue(entry.queueId)
    session.send('second')
    expect(await session.settled).toBe('done')
  } finally {
    await session.destroy()
  }
}, 10000)
