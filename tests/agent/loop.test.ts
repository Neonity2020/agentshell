import { expect, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { closeOpenToolCalls } from '../../src/agent/loop'
import { type Message, ProviderError, type ToolDef, type TurnStats } from '../../src/agent/types'
import { transcriptSchema } from '../../src/shared/protocol'
import { fixture } from './fixture'

const write = { name: 'write', input: { path: 'a.txt', content: 'hi' } }
const read = { name: 'read', input: { path: 'a.txt' } }

test('one text response reports usage and closes one turn', async () => {
  const usage = { inputTokens: 7, outputTokens: 1, cachedTokens: 3 }
  using f = fixture([{ text: 'Done', usage }])
  expect(await f.run()).toMatchObject({ type: 'turn_end', status: 'done', usage, commands: 0 })
  expect(f.events.map((e) => e.type)).toEqual(['user', 'model_call', 'text', 'block_end', 'context', 'turn_end'])
  expect(f.input.transcript.at(-1)?.parts).toEqual([{ type: 'text', text: 'Done' }])
})

test('round trips provider data privately, applies steers before the next step and keeps context once', async () => {
  const providerData = { anthropic: { signature: 'opaque', nested: [{ v: 1 }] } }
  using f = fixture([{ reasoning: 'plan', providerData, toolCalls: [{ ...write, providerData }] }, { text: 'Done' }])
  const image = { path: 'attachments/image.png', mediaType: 'image/png' }
  const images = [image]
  const steer = { queueId: 's1', at: 12, text: 'more', images }
  let ready = false
  f.input.takeSteers = () => (ready ? [steer] : [])
  expect(
    await f.run((event) => {
      if (event.type === 'tool_end') ready = true
    }),
  ).toMatchObject({ status: 'done', commands: 1, failures: 0 })
  const messages = f.provider.requests[1]?.messages
  expect(messages?.[1]?.parts.map((p) => ('providerData' in p ? p.providerData : null))).toEqual([
    providerData,
    providerData,
  ])
  expect(messages?.[2]?.parts[0]).toMatchObject({ type: 'tool_result', status: 'ok', callId: 'call-1' })
  expect(messages?.[3]?.parts).toEqual([
    { type: 'text', text: 'more' },
    { type: 'image', ...image },
  ])
  expect(JSON.stringify(messages).match(/<context>/g)).toHaveLength(1)
  expect(f.events.filter((e) => e.type === 'user')[1]).toMatchObject({
    at: 12,
    queueId: 's1',
    queued: false,
    images: 1,
  })
  expect(JSON.stringify(f.events)).not.toContain('opaque')
})

test('invalid input and unknown tools never execute, denial is fed back to the model', async () => {
  using f = fixture([
    { toolCalls: [{ name: 'bash', input: { command: 'echo nope' } }, { name: 'unknown', input: {} }, write] },
    { text: 'Done' },
  ])
  f.input.approvalMode = 'ask'
  expect(await f.run()).toMatchObject({ status: 'done', commands: 3, failures: 3 })
  expect(f.events.filter((e) => e.type === 'approval_request')).toHaveLength(1)
  expect(f.events.some((e) => e.type === 'tool_start')).toBe(false)
  expect(f.provider.requests[1]?.messages.at(-1)?.parts.map((p) => p.type === 'tool_result' && p.status)).toEqual([
    'invalid_input',
    'invalid_input',
    'denied',
  ])
  expect(existsSync(join(f.cwd, 'a.txt'))).toBe(false)
})

test('retries honor retry-after and are bounded, without repeating the user message', async () => {
  const error = new ProviderError('busy', { status: 429, retryable: true, retryAfterMs: 33 })
  using f = fixture([{ error }, { text: 'ok' }])
  expect(await f.run()).toMatchObject({ status: 'done' })
  expect(f.events.filter((e) => e.type === 'retry')).toMatchObject([{ attempt: 1, delayMs: 33 }])
  expect(f.events.filter((e) => e.type === 'retry_end')).toHaveLength(1)
  expect(f.input.transcript).toHaveLength(2)
  using failed = fixture(Array(4).fill({ error }))
  expect(await failed.run()).toMatchObject({ status: 'error', error: 'busy' })
  expect(failed.provider.requests).toHaveLength(4)
})

test('one reasoning rejection strips only reasoning metadata, with no generic 400 retry', async () => {
  const providerData = { a: { item: 1 } }
  const error = new ProviderError('Invalid thinking signature', { status: 400, retryable: false })
  using f = fixture([{ reasoning: 'ok', providerData, toolCalls: [{ ...read, providerData }] }, { error }, { error }])
  expect(await f.run()).toMatchObject({ status: 'error' })
  expect(f.provider.requests).toHaveLength(3)
  expect(f.provider.requests[2]?.messages[1]?.parts[0]).toEqual({ type: 'reasoning', text: 'ok' })
  expect(f.provider.requests[2]?.messages[1]?.parts[1]).toMatchObject({ providerData })
})

test('contiguous read-only calls run four at a time and never cross a writing call', async () => {
  let active = 0
  let peak = 0
  const order: string[] = []
  const probe: ToolDef = {
    name: 'probe',
    readOnly: true,
    description: 'probe',
    schema: z.string(),
    async execute(id) {
      active++
      peak = Math.max(peak, active)
      await Bun.sleep(id === '0' ? 20 : 1)
      active--
      order.push(String(id))
      return { output: String(id) }
    },
  }
  const serial: ToolDef = {
    ...probe,
    name: 'serial',
    readOnly: false,
    async execute() {
      order.push(`serial:${active}`)
      return { output: 'written' }
    },
  }
  const calls = Array.from({ length: 8 }, (_, i) => ({ name: i === 5 ? 'serial' : 'probe', input: String(i) }))
  using f = fixture([{ toolCalls: calls }, { text: 'ok' }])
  f.input.tools = [probe, serial]
  expect(await f.run()).toMatchObject({ status: 'done', commands: 8, failures: 0 })
  expect(peak).toBe(4)
  expect(order[5]).toBe('serial:0')
  expect(order.indexOf('0')).toBeGreaterThan(order.indexOf('1'))
  expect(f.input.transcript[2]?.parts.map((p) => p.type === 'tool_result' && p.output)).toEqual([
    '0',
    '1',
    '2',
    '3',
    '4',
    'written',
    '6',
    '7',
  ])
})

test('the loop has no step cap and keeps running tool steps until the model stops calling tools', async () => {
  const steps = Array.from({ length: 60 }, () => ({ toolCalls: [read] }))
  using f = fixture([{ toolCalls: [write] }, ...steps, { text: 'Done' }])
  f.input.deps.runLimits = { maxRepeatedToolCalls: null }
  expect(await f.run()).toMatchObject({ type: 'turn_end', status: 'done', commands: 61, failures: 0 })
  expect(f.provider.requests).toHaveLength(62)
  expect(f.events.filter((e) => e.type === 'tool_end').map((e) => e.status)).toEqual(Array(61).fill('ok'))
  expect(f.events.filter((e) => e.type === 'turn_end').map((e) => e.status)).toEqual(['done'])
})

test('shouldStop ends the turn before the next model call and reports the reason', async () => {
  using f = fixture([
    { toolCalls: [write], usage: { inputTokens: 10, outputTokens: 5 } },
    { toolCalls: [read] },
    { text: 'Done' },
  ])
  const seen: TurnStats[] = []
  f.input.deps.shouldStop = (stats) => {
    seen.push(stats)
    return stats.commands >= 1 ? 'budget exhausted' : undefined
  }
  expect(await f.run()).toMatchObject({ type: 'turn_end', status: 'error', error: 'budget exhausted', commands: 1 })
  expect(f.provider.requests).toHaveLength(1)
  expect(f.events.filter((e) => e.type === 'error')).toMatchObject([{ code: 'stopped', message: 'budget exhausted' }])
  expect(seen).toMatchObject([
    { steps: 0, commands: 0, failures: 0, usage: { inputTokens: 0, outputTokens: 0 } },
    { steps: 1, commands: 1, failures: 0, usage: { inputTokens: 10, outputTokens: 5 } },
  ])
  expect(f.input.transcript.map((m) => m.role)).toEqual(['user', 'assistant', 'user'])
})

test('interrupting parallel reads preserves finished results on either side of a pending call', async () => {
  const toolCalls = ['first', 'pending', 'last'].map((input) => ({ name: 'probe', input }))
  using f = fixture([{ toolCalls }])
  f.input.tools = [
    {
      name: 'probe',
      readOnly: true,
      description: 'probe',
      schema: z.string(),
      async execute(input) {
        if (input === 'pending') return Promise.withResolvers<never>().promise
        if (input === 'last') setImmediate(() => f.abort.abort())
        return { output: String(input) }
      },
    },
  ]
  expect(await f.run()).toMatchObject({ status: 'interrupted', commands: 3, failures: 1 })
  expect(f.input.transcript.at(-1)?.parts).toMatchObject([
    { callId: 'call-1', status: 'ok', output: 'first' },
    { callId: 'call-2', status: 'interrupted' },
    { callId: 'call-3', status: 'ok', output: 'last' },
  ])
  expect(f.events.filter((e) => e.type === 'tool_end')).toHaveLength(3)
})

for (const phase of ['stream', 'approval', 'tool', 'backoff']) {
  test(`abort during ${phase} ends promptly with no dangling tool calls`, async () => {
    const pending = Promise.withResolvers<never>()
    using f = fixture([
      phase === 'backoff'
        ? { error: new ProviderError('busy', { retryable: true }) }
        : { text: 'partial', toolCalls: [write, read], wait: phase === 'stream' ? pending.promise : undefined },
    ])
    f.input.approvalMode = phase === 'approval' ? 'ask' : 'auto'
    const cancel = () => {
      setTimeout(() => f.abort.abort(), 5)
      return pending.promise
    }
    f.input.requestApproval = cancel
    f.input.deps.sleep = cancel
    f.input.tools = f.input.tools.map((t) => (t.name === 'write' ? { ...t, execute: cancel } : t))
    expect(
      await f.run((e) => {
        if (phase === 'stream' && e.type === 'text') cancel()
      }),
    ).toMatchObject({ status: 'interrupted' })
    if (phase !== 'backoff') {
      expect(f.input.transcript[1]?.parts[0]).toMatchObject({ type: 'text', text: 'partial' })
      expect(f.events.filter((e) => e.type === 'tool_end').map((e) => e.status)).toEqual(['interrupted', 'interrupted'])
    }
  })
}

test('closing an interrupted batch preserves existing results and is idempotent', () => {
  const transcript: Message[] = [
    {
      role: 'assistant',
      parts: [
        { type: 'tool_call', callId: 'a', ...read },
        { type: 'tool_call', callId: 'b', ...write },
      ],
    },
    { role: 'user', parts: [{ type: 'tool_result', callId: 'a', name: 'read', output: 'ok', isError: false }] },
  ]
  expect(transcriptSchema.safeParse(transcript).success).toBe(false)
  expect(closeOpenToolCalls(transcript, 'interrupted', 'stop')).toMatchObject([{ callId: 'b', status: 'interrupted' }])
  expect(closeOpenToolCalls(transcript, 'interrupted', 'stop')).toEqual([])
  expect(transcriptSchema.safeParse(transcript).success).toBe(true)
})

test('a cancelled turn waits for its tool to unwind, but stops waiting when the tool ignores abort', async () => {
  const release = Promise.withResolvers<void>()
  let unwound = false
  const probe = (body: (signal: AbortSignal) => Promise<{ output: string }>): ToolDef => ({
    name: 'probe',
    description: 'probe',
    readOnly: false,
    schema: z.string(),
    async execute(_input, ctx) {
      return body(ctx.signal)
    },
  })

  using patient = fixture([{ toolCalls: [{ name: 'probe', input: 'wait' }] }])
  patient.input.deps.drainToolsOnAbort = true
  patient.input.tools = [
    probe(async (signal) => {
      setImmediate(() => patient.abort.abort())
      await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }))
      await release.promise
      unwound = true
      return { output: 'unwound' }
    }),
  ]
  const run = patient.run()
  await Bun.sleep(40)
  expect(patient.events.some((e) => e.type === 'turn_end')).toBe(false)
  release.resolve()
  expect(await run).toMatchObject({ type: 'turn_end', status: 'interrupted' })
  expect(unwound).toBe(true)

  using stubborn = fixture([{ toolCalls: [{ name: 'probe', input: 'hang' }] }])
  stubborn.input.deps.drainToolsOnAbort = true
  stubborn.input.deps.drainTimeoutMs = 40
  stubborn.input.tools = [
    probe(() => {
      setImmediate(() => stubborn.abort.abort())
      return Promise.withResolvers<never>().promise
    }),
  ]
  expect(await stubborn.run()).toMatchObject({ type: 'turn_end', status: 'interrupted' })
  expect(stubborn.events.find((e) => e.type === 'error')).toMatchObject({ code: 'drain_timeout' })
})

test('the system prompt states the effective shell policy when the caller leaves it unset', async () => {
  using f = fixture([{ text: 'ok' }])
  delete f.input.deps.shellAccess
  await f.run()
  expect(f.provider.requests[0]?.system).toContain('Shell access: workspace.')
})
