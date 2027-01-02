import { expect, test } from 'bun:test'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { MEMORY_LIMIT, MEMORY_NOTE_LIMIT, memoryPrompt, memoryTargets, memoryTool } from '../../src/agent/memory'
import type { ToolContext } from '../../src/agent/types'
import { requiresFreshApproval } from '../../src/shared/protocol'
import { fixture } from './fixture'

const projectId = '6b1e2f5c-3c2f-4d0b-9c2e-6a7d8e9f0a1b'
const ctx: ToolContext = {
  callId: 'call-1',
  sessionId: 'example',
  cwd: '/tmp',
  sessionDir: '/tmp',
  readRegistry: new Map(),
  signal: new AbortController().signal,
  emit: () => {},
  requestApproval: async () => true,
}
function put(path: string, content: string) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, content)
}

test('memory targets follow the session scope and ignore values that could escape the home', () => {
  const targets = memoryTargets('/home', { bot: 'Tank', projectId })
  expect(targets.map((target) => target.scope)).toEqual(['global', 'bot', 'project'])
  expect(targets[0]?.path).toBe(join('/home', 'memory', 'global', 'MEMORY.md'))
  expect(targets[1]?.path).toBe(join('/home', 'memory', 'bots', 'Tank', 'MEMORY.md'))
  expect(targets[2]?.path).toBe(join('/home', 'memory', 'projects', projectId, 'MEMORY.md'))
  expect(memoryTargets('/home', { bot: '../../etc' }).map((target) => target.scope)).toEqual(['global'])
  expect(memoryTargets('/home', { projectId: '../x' }).map((target) => target.scope)).toEqual(['global'])
  expect(memoryTargets('/home').map((target) => target.scope)).toEqual(['global'])
})

test('add stores one note per line, skips duplicates and remove needs an exact match', async () => {
  using f = fixture()
  const target = memoryTargets(f.home, { bot: 'Tank' })
  const tool = memoryTool(target)
  const run = (input: Parameters<typeof tool.execute>[0]) => tool.execute(input, ctx)

  expect(await run({ action: 'add', scope: 'bot', content: 'Prefer pnpm.\nKeep replies short.\n' })).toEqual({
    output: 'Remembered 2 notes in bot memory.',
  })
  expect(readFileSync(join(f.home, 'memory', 'bots', 'Tank', 'MEMORY.md'), 'utf8')).toBe(
    '- Prefer pnpm.\n- Keep replies short.\n',
  )
  expect(await run({ action: 'add', scope: 'bot', content: 'Prefer pnpm.' })).toEqual({
    output: 'Already remembered in bot memory.',
  })
  expect(await run({ action: 'remove', scope: 'bot', content: '- Keep replies short.' })).toEqual({
    output: 'Removed 1 note from bot memory.',
  })
  expect(readFileSync(join(f.home, 'memory', 'bots', 'Tank', 'MEMORY.md'), 'utf8')).toBe('- Prefer pnpm.\n')
  expect(await run({ action: 'remove', scope: 'bot', content: 'Keep replies short.' })).toEqual({
    isError: true,
    output: 'No note matches exactly. Copy the note text as it appears in memory.',
  })
  expect(await run({ action: 'remove', scope: 'bot', content: 'Prefer pnpm.' })).toEqual({
    output: 'Removed 1 note from bot memory.',
  })
  expect(existsSync(join(f.home, 'memory', 'bots', 'Tank', 'MEMORY.md'))).toBe(false)
})

test('the tool rejects secrets, oversized notes and a full scope, and scopes stay per session', async () => {
  using f = fixture()
  const targets = memoryTargets(f.home, { bot: 'Tank' })
  const tool = memoryTool(targets, (value) => value.replace('sk-live-1', '[redacted]'))
  const run = (input: Parameters<typeof tool.execute>[0]) => tool.execute(input, ctx)

  expect(await run({ action: 'add', scope: 'bot', content: 'token sk-live-1' })).toEqual({
    isError: true,
    output: 'Remove credentials before storing a memory note.',
  })
  expect(await run({ action: 'add', scope: 'bot', content: 'x'.repeat(MEMORY_NOTE_LIMIT + 1) })).toEqual({
    isError: true,
    output: `Each note must be at most ${MEMORY_NOTE_LIMIT} characters. Split or shorten it.`,
  })
  const note = (i: number) => `${String.fromCharCode(97 + i)}${'y'.repeat(MEMORY_NOTE_LIMIT - 1)}`
  for (let i = 0; i < 11; i++) {
    expect((await run({ action: 'add', scope: 'bot', content: note(i) })).output).toBe(
      'Remembered 1 note in bot memory.',
    )
  }
  const full = await run({ action: 'add', scope: 'bot', content: note(11) })
  expect(full.isError).toBe(true)
  expect(full.output).toContain('Memory is full')
  // A bot session owns no project scope, so the file tree stays under its own bot directory.
  expect(targets.map((target) => target.scope)).toEqual(['global', 'bot'])
})

test('the tool schema offers exactly the scopes the host granted', () => {
  const tool = memoryTool(memoryTargets('/home', { bot: 'Tank' }))
  expect(tool.schema.safeParse({ action: 'add', scope: 'bot', content: 'x' }).success).toBe(true)
  expect(tool.schema.safeParse({ action: 'add', scope: 'project', content: 'x' }).success).toBe(false)
  expect(tool.schema.safeParse({ action: 'add', scope: '../../../etc', content: 'x' }).success).toBe(false)
})

test('context block carries only the scopes of the running session, and nothing when memory is empty', async () => {
  using f = fixture([{ text: 'ok' }, { text: 'ok' }, { text: 'ok' }, { text: 'ok' }])
  const first = () => {
    const parts = f.provider.requests.at(-1)?.messages[0]?.parts ?? []
    return parts.map((part) => ('text' in part ? part.text : '')).join('')
  }
  await f.run()
  expect(first()).toContain('<agents-md>')
  expect(first()).not.toContain('<memory>')

  put(join(f.home, 'memory', 'global', 'MEMORY.md'), '- answer in Chinese\n')
  put(join(f.home, 'memory', 'bots', 'Tank', 'MEMORY.md'), '- watch my back\n')
  put(join(f.home, 'memory', 'bots', 'Other', 'MEMORY.md'), '- other bot note\n')
  put(join(f.home, 'memory', 'projects', projectId, 'MEMORY.md'), '- run bun test first\n')

  f.input.deps.memory = { bot: 'Tank' }
  f.input.transcript.length = 0
  f.input.userText = 'tank'
  await f.run()
  expect(first()).toContain('<memory>')
  expect(first()).toContain('## global\n- answer in Chinese')
  expect(first()).toContain('## bot\n- watch my back')
  expect(first()).not.toContain('other bot note')
  expect(first()).not.toContain('run bun test first')

  f.input.deps.memory = { projectId }
  f.input.transcript.length = 0
  f.input.userText = 'project'
  await f.run()
  expect(first()).toContain('## project\n- run bun test first')
  expect(first()).not.toContain('watch my back')

  f.input.transcript.length = 0
  f.input.userText = 'legacy'
  f.input.deps.memory = {}
  await f.run()
  expect(first()).toContain('## global\n- answer in Chinese')
  expect(first()).not.toContain('## bot')
})

test('an oversized memory file is truncated instead of flooding the context', async () => {
  using f = fixture()
  const path = join(f.home, 'memory', 'global', 'MEMORY.md')
  put(path, `${'- z'.repeat(4000)}\n- last\n`)
  const text = await memoryPrompt(memoryTargets(f.home))
  expect(text).toContain('[… memory truncated …]')
  expect(text?.length ?? 0).toBeLessThan(MEMORY_LIMIT + 400)
})

test('memory writes go through approval every time in ask mode', async () => {
  expect(requiresFreshApproval('memory')).toBe(true)
  using f = fixture([
    {
      toolCalls: [{ name: 'memory', input: { action: 'add', scope: 'bot', content: 'remember this' } }],
    },
    { text: 'ok' },
  ])
  f.input.approvalMode = 'ask'
  f.input.deps.memory = { bot: 'Tank' }
  f.input.deps.allowedTools = new Set(['memory'])
  f.input.tools = [...f.input.tools, memoryTool(memoryTargets(f.home, { bot: 'Tank' }))]
  await f.run()
  expect(f.events.some((event) => event.type === 'approval_request')).toBe(true)
  expect(f.events.find((event) => event.type === 'tool_end')).toMatchObject({ isError: true, status: 'denied' })
  expect(existsSync(join(f.home, 'memory', 'bots', 'Tank', 'MEMORY.md'))).toBe(false)
})
