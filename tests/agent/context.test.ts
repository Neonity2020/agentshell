import { expect, test } from 'bun:test'
import { applyCompaction, compactionCut, estimateTokens, truncateToolOutput } from '../../src/agent/context'
import { type Message, transcriptSchema } from '../../src/shared/protocol'
import { scriptedProvider } from '../fake-provider'
import { fixture } from './fixture'

const user: Message = { role: 'user', parts: [{ type: 'text', text: 'verbatim!' }] }
const reply: Message = { role: 'assistant', parts: [{ type: 'text', text: 'ok' }] }
const call: Message = {
  role: 'assistant',
  parts: [
    { type: 'tool_call', callId: 'one', name: 'read', input: { path: 'file' }, providerData: { demo: { id: 3 } } },
  ],
}
const result: Message = {
  role: 'user',
  parts: [{ type: 'tool_result', callId: 'one', name: 'read', output: 'ok', isError: false }],
}

test('truncation preserves the head, tail and path only above the limit', () => {
  const input = 'a'.repeat(20000) + 'x'.repeat(500) + 'b'.repeat(9500)
  const opts = { limit: 30000, outputPath: 'outputs/t.txt' }
  expect(truncateToolOutput(input, opts)).toBe(input)
  const output = truncateToolOutput(`X${input}`, opts)
  expect(output.startsWith(`X${'a'.repeat(19999)}`)).toBe(true)
  expect(output.endsWith('b'.repeat(9500))).toBe(true)
  expect(output).toContain('501 chars truncated; full output: outputs/t.txt')
  expect(output.length).toBeLessThanOrEqual(30000)
})

test('token estimate rounds up and counts images', () => {
  expect(
    estimateTokens([user, reply, { role: 'user', parts: [{ type: 'image', path: 'a.png', mediaType: 'image/png' }] }]),
  ).toBe(1504)
})

test('largest legal cut keeps four messages and never splits a call from its results', () => {
  expect(compactionCut([user, reply, user, reply], 2)).toBeNull()
  expect(compactionCut([call, result, reply, user, reply], 3)).toBeNull()
  expect(compactionCut([user, call, result, reply, user, reply], 4)).toBe(1)
  expect(compactionCut([user, reply, user, call, result, reply], 2)).toBe(2)
  expect(compactionCut([user, call, result, reply, user, reply, user], 6)).toBe(3)
})

test('summary keeps the current request verbatim and retains opaque provider data and pairing', () => {
  const transcript = [user, reply, user, call, result, reply, user]
  const cut = compactionCut(transcript, 2)
  if (cut === null) throw new Error('Expected a valid cut')
  applyCompaction(transcript, 2, cut, 'Summary')
  expect(transcript[0]?.parts.at(-1)).toEqual(user.parts[0])
  expect(transcript[1]).toBe(call)
  expect(transcriptSchema.safeParse(transcript).success).toBe(true)
})

test('exactly at the threshold skips compression, just above it uses only the legal prefix and records usage', async () => {
  for (const extra of [0, 1]) {
    using f = fixture([{ text: 'final', usage: { inputTokens: 8, outputTokens: 1 } }])
    const summaries = scriptedProvider([{ text: 'short', usage: { inputTokens: 40, outputTokens: 2 } }])
    const first: Message = { role: 'user', parts: [{ type: 'text', text: 'x'.repeat(400) }] }
    f.input.transcript.push(first, reply, call, result)
    const estimate = estimateTokens(f.input.transcript) + 1
    f.input.deps.contextWindow = 2 * (estimate - extra)
    f.input.deps.compactionThreshold = 0.5
    f.input.deps.compactionProvider = summaries
    f.input.deps.persona = { role: 'Technical editor', style: '', instructions: '' }
    const end = await f.run()
    expect(end).toMatchObject({ type: 'turn_end', status: 'done' })
    expect(summaries.requests).toHaveLength(extra)
    expect(f.provider.requests).toHaveLength(1)
    if (extra) {
      expect(summaries.requests[0]).toMatchObject({ tools: [], messages: [first] })
      expect(summaries.requests[0]?.system).not.toContain('Technical editor')
      expect(f.provider.requests[0]?.system).toContain('Technical editor')
      expect(end).toMatchObject({ usage: { inputTokens: 48, outputTokens: 3 } })
      expect(f.input.transcript[0]?.parts[0]).toMatchObject({ text: '[Summary of earlier conversation]\nshort' })
      expect(f.input.transcript[2]).toBe(call)
      expect(f.events.map((e) => e.type).slice(0, 4)).toEqual(['user', 'compaction', 'context', 'model_call'])
      expect(f.events.filter((e) => e.type === 'text')).toMatchObject([{ delta: 'final' }])
    } else expect(f.input.transcript[0]).toBe(first)
  }
})

test('repeated summaries preserve only one copy of the current request with its image and never split a tool pair', async () => {
  const step = { toolCalls: [{ name: 'read', input: { path: 'missing' } }] }
  using f = fixture([step, step, step, { text: 'done' }])
  const summaries = scriptedProvider([{ text: 'A' }, { text: '🦊'.repeat(2100) }])
  f.input.images = [{ path: 'attachments/a.png', mediaType: 'image/png' }]
  f.input.deps.contextWindow = 100
  f.input.deps.compactionProvider = summaries
  expect(await f.run()).toMatchObject({ status: 'done' })
  expect(summaries.requests).toHaveLength(2)
  const parts = f.input.transcript[0]?.parts
  expect(parts).toMatchObject([
    { text: `[Summary of earlier conversation]\n${'🦊'.repeat(2000)}` },
    { text: '\nCurrent request (verbatim):\n' },
    { text: 'task' },
    { type: 'image', path: 'attachments/a.png' },
  ])
  expect(transcriptSchema.safeParse(f.input.transcript).success).toBe(true)
})

test('a failed or empty summary leaves history untouched and proceeds without exposing the provider error', async () => {
  for (const step of [{ error: new Error('private response') }, { text: '' }]) {
    using f = fixture([step, { text: 'finished' }])
    f.input.transcript.push(user, reply, user, reply)
    f.input.deps.lastContextTokens = 150000
    expect(await f.run()).toMatchObject({ status: 'done' })
    expect(f.events[1]).toMatchObject({ type: 'error', code: 'compaction_failed' })
    expect(JSON.stringify(f.events)).not.toContain('private response')
    expect(f.input.transcript.slice(0, 4)).toEqual([user, reply, user, reply])
    expect(f.provider.requests[1]?.messages).toHaveLength(5)
  }
})

test('interrupt during a pending summary preserves reported usage without another model call', async () => {
  const gate = Promise.withResolvers<void>()
  const usage = { inputTokens: 50, outputTokens: 3 }
  using f = fixture([{ usage, wait: gate.promise }])
  f.input.transcript.push(user, reply, user, reply)
  f.input.deps.contextWindow = 1
  const running = f.run()
  while (!f.provider.requests.length) await Bun.sleep(1)
  f.abort.abort()
  expect(await running).toMatchObject({ status: 'interrupted', usage })
  gate.resolve()
  expect(f.provider.requests).toHaveLength(1)
  expect(f.input.transcript).toHaveLength(5)
})

test('a replacement history during summarization wins over a stale summary', async () => {
  using f = fixture([{ text: 'summary' }, { text: 'done' }])
  f.input.transcript.push(user, reply, user, reply)
  f.input.deps.contextWindow = 1
  const replacement: Message = { role: 'user', parts: [{ type: 'text', text: 'edited' }] }
  f.input.deps.beforeModel = async () => {
    if (f.provider.requests.length) f.input.transcript.splice(0, 5, replacement)
  }
  expect(await f.run()).toMatchObject({ status: 'done' })
  expect(f.input.transcript[0]).toBe(replacement)
  expect(f.events.some((e) => e.type === 'compaction')).toBe(false)
  expect(f.provider.requests[1]?.messages[0]?.parts.at(-1)).toEqual(replacement.parts[0])
})
