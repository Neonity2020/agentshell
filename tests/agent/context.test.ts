import { expect, test } from 'bun:test'
import { applyCompaction, compactionCut, estimateTokens, truncateToolOutput } from '../../src/agent/context'
import { type Message, transcriptSchema } from '../../src/shared/protocol'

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
