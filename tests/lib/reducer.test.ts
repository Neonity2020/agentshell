import { expect, test } from 'bun:test'
import { applyEvent, applySnapshot, initialState, revealText } from '../../src/lib/reducer'
import type { SessionEvent, WireEvent } from '../../src/shared/protocol'
import { snapshot, state } from './fixture'

const request = { callId: 'one', name: 'write', input: { path: 'a.txt', content: 'a' }, at: 10 }
const tool = { type: 'tool_start', ...request } satisfies SessionEvent
const end = {
  type: 'turn_end',
  status: 'done',
  usage: { inputTokens: 2, outputTokens: 1 },
  commands: 1,
  failures: 0,
  durationMs: 10,
  at: 20,
} satisfies SessionEvent
const echo = { type: 'user', text: 'later', queueId: 'q', queued: true, at: 8 } satisfies SessionEvent

function sequence(...events: SessionEvent[]): WireEvent[] {
  return events.map((event, i) => ({ ...event, seq: i + 1 }))
}

test('history and live events produce identical items without reusing the history cursor', () => {
  const history = sequence(
    { type: 'user', text: 'write', at: 1 },
    { type: 'reasoning', delta: 'plan', at: 2 },
    { type: 'text', delta: 'hello', at: 3 },
    { type: 'text', delta: '!', at: 4 },
    tool,
    { type: 'tool_end', callId: 'one', name: 'write', output: 'written', isError: false, status: 'ok', at: 12 },
    { type: 'text', delta: 'done', at: 13 },
    end,
  )
  const replay = applySnapshot({ ...snapshot, history, seq: 300 })
  expect(replay.items).toEqual(history.reduce(applyEvent, initialState).items)
  expect(replay.items).toMatchObject([
    { kind: 'user', text: 'write' },
    { kind: 'assistant', reasoning: 'plan', text: 'hello!', streaming: false },
    { kind: 'tools', live: false, items: [{ status: 'ok', title: 'write a.txt' }] },
    { kind: 'assistant', text: 'done', streaming: false },
    { kind: 'turn_end', status: 'done' },
  ])
  expect(replay.lastSeq).toBe(300)
  expect(replay.pendingText).toBe('')
  expect(replay.replaying).toBe(false)
  expect(initialState.items).toEqual([])
})

test('parallel output stays with its call, final result replaces partial output and new text seals the group', () => {
  const running = sequence(
    tool,
    { ...tool, callId: 'two' },
    echo,
    { type: 'tool_output', callId: 'one', delta: 'a', at: 11 },
    { type: 'tool_output', callId: 'one', delta: 'b', at: 12 },
  ).reduce(applyEvent, initialState)
  const finished = sequence(
    {
      type: 'tool_end',
      callId: 'one',
      name: 'write',
      output: 'final',
      status: 'error',
      isError: true,
      exitCode: 2,
      at: 13,
    },
    { type: 'tool_end', callId: 'two', name: 'write', output: 'stopped', status: 'interrupted', isError: true, at: 14 },
    { type: 'text', delta: 'next', at: 15 },
  ).reduce(applyEvent, running)
  expect(running.items[0]).toMatchObject({ live: true, items: [{ output: 'ab' }, { output: '' }] })
  expect(finished.items[0]).toMatchObject({
    live: false,
    items: [{ output: 'final', status: 'error', exitCode: 2 }, { status: 'interrupted' }],
  })
  expect(finished.pendingText).toBe('next')
})

test('tool-only steps group together until user delivery or turn end, including synthetic errors', () => {
  const result = sequence(
    { type: 'tool_end', name: 'read', callId: 'a', status: 'invalid_input', output: 'bad', isError: true, at: 1 },
    { type: 'model_call', turn: 1, at: 2 },
    { type: 'block_end', at: 2 },
    { type: 'tool_end', name: 'read', callId: 'b', status: 'step_limit', output: 'limit', isError: true, at: 3 },
    { type: 'user', text: 'next', at: 4 },
    tool,
    end,
  ).reduce(applyEvent, initialState)
  expect(result.items).toMatchObject([
    { kind: 'tools', live: false, items: [{ status: 'error' }, { status: 'error' }] },
    { kind: 'user' },
    { kind: 'tools', live: false },
    { kind: 'turn_end' },
  ])
})

test('pending approval survives refresh, allow and tool_start share one card, deny is distinct', () => {
  const pending = applyEvent(initialState, { type: 'approval_request', ...request, seq: 1 })
  expect(pending.approval).toEqual(request)
  const refreshed = applySnapshot({ ...snapshot, state: { ...state, pendingApproval: request } })
  expect(refreshed.items[0]).toMatchObject({ items: [{ status: 'awaiting_approval' }] })
  expect(refreshed.approval).toEqual(request)
  const allow = applyEvent(refreshed, { type: 'approval_result', decision: 'allow', callId: 'one', at: 2, seq: 6 })
  expect(allow.approval).toBeNull()
  expect(applyEvent(allow, { ...tool, seq: 7 }).items).toMatchObject([{ items: [{ status: 'running' }] }])
  const denied = applyEvent(pending, { type: 'approval_result', decision: 'deny', callId: 'one', at: 3, seq: 2 })
  expect(denied.approval).toBeNull()
  expect(denied.items).toMatchObject([{ items: [{ status: 'denied', output: 'Denied by user' }] }])
})

test('queued messages never interrupt streaming and move to delivery position once', () => {
  const queued = sequence({ type: 'text', delta: 'first', at: 3 }, echo, {
    type: 'text',
    delta: ' second',
    at: 4,
  }).reduce(applyEvent, initialState)
  expect(queued.pendingText).toBe('first second')
  expect(queued.items).toMatchObject([{ text: '' }, { queued: true }])
  expect(revealText(queued, 5).items).toMatchObject([{ text: 'first' }, { queued: true }])
  const delivered = applyEvent(queued, { ...echo, queued: false, seq: 4 })
  expect(delivered.items).toMatchObject([
    { text: 'first second', streaming: false },
    { id: 'q', queued: false },
  ])
  expect(applyEvent(queued, { type: 'unqueued', state, queueId: 'q', at: 9, seq: 5 }).items).toHaveLength(1)
  expect(applyEvent(queued, { type: 'returned', returnId: 'q', texts: ['later'], at: 10, seq: 5 }).items).toHaveLength(
    1,
  )
  const given = applyEvent(queued, { ...end, status: 'interrupted', giveBack: [{ ...echo, images: [] }], seq: 5 })
  expect(given.items.map((item) => item.kind)).toEqual(['assistant', 'turn_end'])
})

test('hello retains the resume cursor until applied, reset replaces stale history, queue and state', () => {
  const old = applySnapshot({ ...snapshot, seq: 200, history: sequence(tool) })
  const resumed = applyEvent(old, { type: 'hello', resumed: true, state, seq: 220, at: 4 })
  expect(resumed.lastSeq).toBe(200)
  const next = { ...snapshot, state: { ...state, followups: [echo] } }
  const reset = applyEvent(old, {
    type: 'hello',
    resumed: false,
    snapshot: next,
    state: next.state,
    seq: next.seq,
    at: 5,
  })
  expect(reset.items).toMatchObject([{ kind: 'user', id: 'q', queued: true }])
  expect(reset.lastSeq).toBe(next.seq)
  const changed = applyEvent(reset, { type: 'queue_changed', state, at: 6, seq: 6 })
  expect(changed.state).toBe(state)
  expect(applyEvent(changed, { type: 'title', title: 'new', at: 7, seq: 7 }).state?.title).toBe('new')
})

test('a later model step can reuse a call ID without replacing the previous result', () => {
  const run = sequence(
    tool,
    { type: 'tool_end', callId: 'one', name: 'write', output: 'first', isError: false, status: 'ok', at: 11 },
    { type: 'model_call', turn: 1, at: 12 },
    { type: 'block_end', at: 13 },
    { ...tool, at: 14, input: { path: 'b.txt' } },
    { type: 'tool_end', callId: 'one', name: 'write', output: 'second', isError: false, status: 'ok', at: 15 },
    end,
  ).reduce(applyEvent, initialState)
  expect(run.items[0]).toMatchObject({
    items: [
      { title: 'write a.txt', output: 'first' },
      { title: 'write b.txt', output: 'second' },
    ],
  })
})

test('compaction seals the tool group and separates the following answer in both replay and live views', () => {
  const events = sequence(
    tool,
    {
      type: 'tool_end',
      callId: 'one',
      name: 'write',
      output: 'some',
      outputPath: 'outputs/one.txt',
      isError: false,
      status: 'ok',
      at: 11,
    },
    { type: 'compaction', beforeTokens: 142000, afterTokens: 19001, at: 12 },
    { type: 'context', usedTokens: 19001, windowTokens: 200000, at: 12 },
    { type: 'text', delta: 'next', at: 13 },
    end,
  )
  const live = events.reduce(applyEvent, applySnapshot(snapshot))
  expect(live.state?.context.usedTokens).toBe(19001)
  expect(live.items).toMatchObject([
    { kind: 'tools', live: false, items: [{ outputPath: 'outputs/one.txt' }] },
    { kind: 'divider', text: 'Context compacted · 142K → 19K tokens' },
    { kind: 'assistant', text: 'next' },
    { kind: 'turn_end' },
  ])
  expect(applySnapshot({ ...snapshot, history: events }).items).toEqual(live.items)
})

test('streaming keeps a visible prefix, then flushes before every block boundary', () => {
  const events = sequence(
    { type: 'reasoning', delta: 'plan', at: 10 },
    { type: 'text', delta: 'hello', at: 1210 },
    { type: 'text', delta: '🌈', at: 1220 },
  )
  const pending = events.reduce(applyEvent, initialState)
  const partial = revealText(pending, 2)
  expect(pending.pendingText).toBe('hello🌈')
  expect(partial.pendingText).toBe('llo🌈')
  expect(partial.items[0]).toMatchObject({ text: 'he', reasoningMs: 1200, streaming: true })
  for (const boundary of sequence(tool, end, { type: 'block_end', at: 1230 })) {
    const flushed = applyEvent(partial, boundary)
    expect(flushed.items[0]).toMatchObject({ text: 'hello🌈', streaming: false })
    expect(flushed.pendingText).toBe('')
    expect(revealText(flushed, 10)).toBe(flushed)
  }
  const refreshed = applySnapshot({ ...snapshot, history: events })
  expect(refreshed.pendingText).toBe('')
  expect(refreshed.items[0]).toMatchObject({ text: 'hello🌈', reasoningMs: 1200 })
  const resumed = applyEvent(partial, { type: 'text', replay: true, delta: '!', at: 1234, seq: 4 })
  expect(resumed.pendingText).toBe('')
  expect(resumed.items[0]).toMatchObject({ text: 'hello🌈!' })
})
