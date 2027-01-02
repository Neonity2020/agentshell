import { expect, test } from 'bun:test'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { DEFAULT_RUN_LIMITS, RunGovernance } from '../../src/agent/governance'
import { ProviderError, type ToolCall, type ToolDef } from '../../src/agent/types'
import { transcriptSchema } from '../../src/shared/protocol'
import { scriptedProvider } from '../fake-provider'
import { fixture } from './fixture'

const write = { name: 'write', input: { path: 'never.txt', content: 'unexpected' } }
const read = (path: string) => ({ name: 'read', input: { path } })
const stopped = (f: ReturnType<typeof fixture>, limit: string) => {
  expect(f.events.filter((e) => e.type === 'error').at(-1)).toMatchObject({
    code: 'stopped',
    message: expect.stringContaining(limit),
  })
  expect(f.events.at(-1)).toMatchObject({ type: 'turn_end', status: 'error', error: expect.stringContaining(limit) })
  expect(transcriptSchema.safeParse(f.input.transcript).success).toBe(true)
}

test('defaults, partial overrides and independent opt-outs', () => {
  expect(new RunGovernance().limits).toEqual(DEFAULT_RUN_LIMITS)
  expect(new RunGovernance({ maxDurationSec: null }).limits).toEqual({ ...DEFAULT_RUN_LIMITS, maxDurationSec: null })
  const unlimited = new RunGovernance({ maxFailures: null, maxRepeatedToolCalls: null })
  for (let i = 0; i < 25; i++) {
    unlimited.failure()
    unlimited.admit({ type: 'tool_call', callId: String(i), ...write })
  }
  expect(unlimited.remainingFailures).toBe(Infinity)
  expect(() => unlimited.check()).not.toThrow()
})

test('repeat detection uses canonical nested arguments, ignores bash descriptions and ages out old calls', () => {
  const guard = new RunGovernance({ maxRepeatedToolCalls: 1 })
  const call = (name: string, input: unknown): ToolCall => ({ type: 'tool_call', callId: 'id', name, input })
  guard.admit(call('test', { nested: { b: 2, a: 1 }, list: [1, 2] }))
  expect(() => guard.admit(call('test', { list: [1, 2], nested: { a: 1, b: 2 } }))).toThrow('maxRepeatedToolCalls')
  guard.admit(call('test', { nested: { a: 1, b: 2 }, list: [2, 1] }))
  guard.admit(call('bash', { command: 'pwd', description: 'one' }))
  expect(() => guard.admit(call('bash', { description: 'two', command: 'pwd' }))).toThrow('maxRepeatedToolCalls')
  for (let i = 0; i < 20; i++) guard.admit(call('test', i))
  expect(() => guard.admit(call('bash', { command: 'pwd', description: 'again' }))).not.toThrow()
})

test('failure budget stops later side effects in a single multi-tool response and pairs skipped calls', async () => {
  using f = fixture([{ toolCalls: [read('absent-a'), read('absent-b'), read('absent-c'), write] }])
  f.input.deps.runLimits = { maxFailures: 2 }
  await f.run()
  stopped(f, 'maxFailures=2')
  expect(f.events.filter((e) => e.type === 'tool_start').map((e) => e.name)).toEqual(['read', 'read'])
  expect(f.input.transcript.at(-1)?.parts).toMatchObject([
    { callId: 'call-1', isError: true, status: 'error' },
    { callId: 'call-2', isError: true, status: 'error' },
    { callId: 'call-3', isError: true, status: 'interrupted' },
    { callId: 'call-4', isError: true, status: 'interrupted' },
  ])
  expect(existsSync(join(f.cwd, 'never.txt'))).toBe(false)
  expect(f.provider.requests).toHaveLength(1)
})

test('default repeat guard catches alternating successful read-only calls across model steps', async () => {
  const calls = ['a', 'b'].map((pattern) => ({ name: 'glob', input: { pattern } }))
  using f = fixture([...Array.from({ length: 7 }, () => ({ toolCalls: calls })), { text: 'unreachable' }])
  await f.run()
  stopped(f, 'maxRepeatedToolCalls=6')
  expect(f.events.filter((e) => e.type === 'tool_start')).toHaveLength(12)
  expect(f.provider.requests).toHaveLength(7)
  expect(f.input.transcript.at(-1)?.parts).toMatchObject([
    { status: 'interrupted', isError: true },
    { status: 'interrupted', isError: true },
  ])
})

test('repetition in a single read-only batch preserves admitted results and blocks remainder', async () => {
  const call = { name: 'glob', input: { pattern: '*.txt' } }
  using f = fixture([{ toolCalls: [call, call, call, write] }])
  f.input.deps.runLimits = { maxRepeatedToolCalls: 2 }
  await f.run()
  stopped(f, 'maxRepeatedToolCalls=2')
  expect(f.events.filter((e) => e.type === 'tool_start')).toHaveLength(2)
  expect(f.input.transcript.at(-1)?.parts).toMatchObject([
    { status: 'ok' },
    { status: 'ok' },
    { status: 'interrupted' },
    { status: 'interrupted' },
  ])
  expect(existsSync(join(f.cwd, 'never.txt'))).toBe(false)
})

test('provider failures consume the failure allowance before any retry', async () => {
  using f = fixture([{ error: new ProviderError('busy', { retryable: true }) }, { text: 'unreachable' }])
  f.input.deps.runLimits = { maxFailures: 1 }
  await f.run()
  stopped(f, 'maxFailures=1')
  expect(f.provider.requests).toHaveLength(1)
  expect(f.events.some((e) => e.type === 'retry')).toBe(false)
})

test('host cost guard is rechecked after a failed model attempt and before retry', async () => {
  const usage = { inputTokens: 1000, outputTokens: 5, cachedTokens: 100 }
  using f = fixture([{ usage, error: new ProviderError('busy', { retryable: true }) }, { text: 'unreachable' }])
  f.input.deps.shouldStop = (stats) => (stats.usage.inputTokens >= 1000 ? 'cost budget' : undefined)
  await f.run()
  stopped(f, 'cost budget')
  expect(f.provider.requests).toHaveLength(1)
  expect(f.events.at(-1)).toMatchObject({ usage })
})

test('summary failure consumes the failure allowance; summary spend is checked before the main call', async () => {
  for (const fail of [true, false]) {
    using f = fixture([{ text: 'unreachable' }])
    for (let i = 0; i < 3; i++) {
      f.input.transcript.push(
        { role: 'user', parts: [{ type: 'text', text: 'request' }] },
        { role: 'assistant', parts: [{ type: 'text', text: 'reply' }] },
      )
    }
    const summary = scriptedProvider([fail ? { error: new Error('summary failed') } : { text: 'summary' }])
    const queued = [{ queueId: 'pending', at: 12, text: 'keep this', images: [] }]
    f.input.takeSteers = () => queued.splice(0)
    f.input.deps.compactionProvider = summary
    f.input.deps.lastContextTokens = 150000
    f.input.deps.runLimits = { maxFailures: 1 }
    let billed = false
    f.input.deps.onModelCall = () => {
      billed = !fail
    }
    f.input.deps.shouldStop = () => (billed ? 'cost budget' : undefined)
    await f.run()
    stopped(f, fail ? 'maxFailures=1' : 'cost budget')
    expect(summary.requests).toHaveLength(1)
    expect(f.provider.requests).toHaveLength(0)
    expect(queued).toHaveLength(1)
    expect(f.events.filter((e) => e.type === 'user')).toHaveLength(1)
  }
})

test.if(process.platform !== 'win32')(
  'deadline stops Git and its child during context setup',
  async () => {
    using f = fixture([{ text: 'unreachable' }])
    const git = join(f.root, 'slow-git')
    // The script outlives the turn by far, so starting it is never a race with the deadline; if the kill failed,
    // the turn would wait for it and the test would time out instead of finishing near the deadline.
    writeFileSync(git, '#!/bin/sh\necho started > started\n(sleep 30; echo finished > finished)\n', { mode: 0o700 })
    const previous = process.env.AGENTSHELL_GIT
    process.env.AGENTSHELL_GIT = git
    try {
      f.input.deps.runLimits = { maxDurationSec: 3 }
      const started = Date.now()
      await f.run()
      stopped(f, 'maxDurationSec=3')
      expect(existsSync(join(f.cwd, 'started'))).toBe(true)
      expect(existsSync(join(f.cwd, 'finished'))).toBe(false)
      expect(Date.now() - started).toBeLessThan(3000 + 2500)
      expect(f.provider.requests).toHaveLength(0)
    } finally {
      if (previous === undefined) delete process.env.AGENTSHELL_GIT
      else process.env.AGENTSHELL_GIT = previous
    }
  },
  10_000,
)

for (const phase of ['stream', 'approval', 'backoff', 'tool'] as const) {
  test(`deadline cancels ${phase} as a governed error, without cancelling the parent or starting another call`, async () => {
    const gate = Promise.withResolvers<void>()
    using f = fixture([
      phase === 'backoff'
        ? { error: new ProviderError('busy', { retryable: true, retryAfterMs: 10000 }) }
        : { text: 'partial', toolCalls: [write], wait: phase === 'stream' ? gate.promise : undefined },
      { text: 'unreachable' },
    ])
    f.input.deps.runLimits = { maxDurationSec: 1 }
    if (phase === 'backoff') f.input.deps.sleep = undefined
    f.input.approvalMode = phase === 'approval' ? 'ask' : 'auto'
    let cleanup = false
    const wait = async (signal?: AbortSignal) => {
      await new Promise<void>((resolve) => {
        if (signal?.aborted) resolve()
        else signal?.addEventListener('abort', () => resolve(), { once: true })
      })
      await Bun.sleep(10)
      cleanup = true
      return false
    }
    f.input.requestApproval = (_, signal) => wait(signal)
    f.input.deps.drainToolsOnAbort = true
    const tool: ToolDef = {
      name: 'write',
      description: 'probe',
      readOnly: false,
      schema: z.unknown(),
      async execute(_, ctx) {
        await wait(ctx.signal)
        return { output: 'unwound' }
      },
    }
    f.input.tools = [tool]
    try {
      await f.run()
      stopped(f, 'maxDurationSec=1')
      expect(f.abort.signal.aborted).toBe(false)
      expect(f.provider.requests).toHaveLength(1)
      expect(f.provider.requests[0]?.signal.aborted).toBe(true)
      if (phase === 'tool') expect(cleanup).toBe(true)
      expect(existsSync(join(f.cwd, 'never.txt'))).toBe(false)
    } finally {
      gate.resolve()
    }
  }, 5000)
}
