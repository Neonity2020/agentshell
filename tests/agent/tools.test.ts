import { expect, test } from 'bun:test'
import { existsSync, mkdirSync, readFileSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { toolPath } from '../../src/agent/tools/files'
import { TOOLS, toolJsonSchemas } from '../../src/agent/tools/registry'
import type { ToolContext } from '../../src/agent/types'
import { fixture } from './fixture'

const path = 'a.txt'
const read = { name: 'read', input: { path } }
const write = { name: 'write', input: { path, content: 'new' } }
const edit = { name: 'edit', input: { path, oldText: 'old', newText: 'new' } }
function bash(command: string, timeoutSec?: number) {
  return { name: 'bash', input: { command, description: 'Run a local check', timeoutSec } }
}
function tools(...toolCalls: { name: string; input: unknown; callId?: string }[]) {
  return fixture([{ toolCalls }, { text: 'ok' }])
}
function ends(f: ReturnType<typeof fixture>) {
  return f.events.filter((e) => e.type === 'tool_end')
}

test('exactly six function schemas and three read-only tools', () => {
  const schemas = toolJsonSchemas(TOOLS)
  expect(schemas.map((t) => t.name)).toEqual(['read', 'write', 'edit', 'bash', 'glob', 'grep'])
  expect(TOOLS.filter((t) => t.readOnly).map((t) => t.name)).toEqual(['read', 'glob', 'grep'])
  expect(schemas.every((t) => t.type === 'function' && t.parameters.type === 'object')).toBe(true)
  expect(schemas.find((t) => t.name === 'bash')?.parameters.required).toEqual(['command', 'description'])
})

test('read numbers lines, paginates, and reports binary, directory and missing files', async () => {
  using f = tools(
    { name: 'read', input: { path, offset: 2, limit: 1 } },
    ...['bin', '.', 'missing'].map((path) => ({ name: 'read', input: { path } })),
  )
  writeFileSync(join(f.cwd, path), 'a\r\nb\r\nc\n')
  writeFileSync(join(f.cwd, 'bin'), Buffer.from([0, 1]))
  await f.run()
  const results = ends(f)
  expect(results[0]?.output).toBe('     2\tb\n[… use offset to read more …]')
  expect(results[1]?.output).toBe('binary file, 2 bytes')
  expect(results[2]?.output).toContain('a.txt')
  expect(results.map((e) => e.status)).toEqual(['ok', 'error', 'error', 'error'])
})

test('write refuses unread files but permits new files, updates read tracking and preserves literal replacements', async () => {
  const nested = 'sub/abc'
  using f = tools(
    write,
    { name: 'write', input: { path: nested, content: 'old' } },
    { name: 'edit', input: { ...edit.input, path: nested, newText: '$& $1' } },
    read,
    write,
  )
  writeFileSync(join(f.cwd, path), 'protected')
  await f.run()
  expect(ends(f)[0]?.output).toContain('file changed on disk')
  expect(ends(f).map((e) => e.status)).toEqual(['error', 'ok', 'ok', 'ok', 'ok'])
  expect(readFileSync(join(f.cwd, nested), 'utf8')).toBe('$& $1')
  expect(readFileSync(join(f.cwd, path), 'utf8')).toBe('new')
})

test('edit requires unique exact context unless replaceAll is explicit', async () => {
  using f = tools(read, edit, { name: 'edit', input: { ...edit.input, replaceAll: true } }, edit)
  writeFileSync(join(f.cwd, path), 'old\nold')
  await f.run()
  expect(ends(f)[1]?.output).toContain('found 2 matches')
  expect(ends(f)[2]?.output).toContain('lines 1-2')
  expect(ends(f)[3]?.output).toContain('oldText not found')
  expect(readFileSync(join(f.cwd, path), 'utf8')).toBe('new\nnew')
})

test('same size and mtime do not hide an external edit', async () => {
  using f = tools(read, edit, write)
  const file = join(f.cwd, path)
  writeFileSync(file, 'old')
  utimesSync(file, 1000, 1000)
  await f.run((e) => {
    if (e.type === 'tool_end' && e.name === 'read') {
      writeFileSync(file, 'alt')
      utimesSync(file, 1000, 1000)
    }
  })
  expect(ends(f).map((e) => e.status)).toEqual(['ok', 'error', 'error'])
  expect(readFileSync(file, 'utf8')).toBe('alt')
})

test('file tools reject parent, sibling-prefix, symlink and dangling-link escapes', async () => {
  using f = tools(
    { name: 'read', input: { path: '../work-extra/secret' } },
    { name: 'read', input: { path: 'link/secret' } },
    { name: 'write', input: { path: 'link/deep/file', content: 'no' } },
    { name: 'write', input: { path: 'dangling', content: 'no' } },
    { name: 'glob', input: { pattern: '**/*', path: 'link' } },
    { name: 'grep', input: { pattern: 'text', path: '..' } },
  )
  const outside = join(f.root, 'work-extra')
  mkdirSync(outside)
  writeFileSync(join(outside, 'secret'), 'text')
  symlinkSync(outside, join(f.cwd, 'link'))
  symlinkSync(join(outside, 'missing'), join(f.cwd, 'dangling'))
  expect(await f.run()).toMatchObject({ failures: 6 })
  expect(existsSync(join(outside, 'deep'))).toBe(false)
  expect(existsSync(join(outside, 'missing'))).toBe(false)
})

test('glob orders by mtime and ignores dependencies, git and symlinks', async () => {
  using f = tools({ name: 'glob', input: { pattern: '**/*.txt' } })
  for (const dir of ['.git', 'node_modules', 'src']) {
    mkdirSync(join(f.cwd, dir))
    writeFileSync(join(f.cwd, dir, path), 'test')
  }
  const old = join(f.cwd, 'old.txt')
  writeFileSync(old, 'old')
  utimesSync(old, 1000, 1000)
  symlinkSync(old, join(f.cwd, 'alias.txt'))
  await f.run()
  expect(ends(f)[0]?.output).toBe('src/a.txt\nold.txt')
})

for (const mode of ['rg', 'fallback']) {
  test(`grep filters, emits context and caps matches via ${mode}`, async () => {
    const input = { pattern: 'two', glob: '*.txt', ignoreCase: true, contextLines: 1, maxResults: 1 }
    using f = tools({ name: 'grep', input }, { name: 'grep', input: { pattern: 'absent' } })
    writeFileSync(join(f.cwd, path), 'one\nTWO\nthree\nfour\ntwo\n')
    writeFileSync(join(f.cwd, 'script.js'), 'two\n')
    const old = process.env.PATH
    try {
      if (mode === 'fallback') process.env.PATH = f.root
      expect(await f.run()).toMatchObject({ failures: 0 })
    } finally {
      process.env.PATH = old
    }
    expect(ends(f).map((e) => e.output)).toEqual(['a.txt:1: one\na.txt:2: TWO\na.txt:3: three', 'No matches.'])
  })
}

test('bash streams before tool_end, merges stderr, flags context access and reports failure', async () => {
  using f = tools(bash('printf hello; printf error >&2; exit 7 # transcript.json'))
  const live: string[] = []
  await f.run((e) => {
    if (e.type === 'tool_output') live.push(e.delta)
  })
  expect(live.join('')).toContain('hello')
  expect(live.join('')).toContain('error')
  expect(f.events.find((e) => e.type === 'tool_start')).toMatchObject({
    editsContext: true,
    description: 'Run a local check',
  })
  expect(ends(f)[0]).toMatchObject({ exitCode: 7, isError: true })
  expect(f.events.findIndex((e) => e.type === 'tool_output')).toBeLessThan(
    f.events.findIndex((e) => e.type === 'tool_end'),
  )
})

test('bash timeout kills its process group', async () => {
  using f = tools(bash('sleep 20 & wait', 1))
  await f.run()
  expect(ends(f)[0]).toMatchObject({ exitCode: 124, isError: true })
  expect(ends(f)[0]?.output).toContain('timed out')
})

test('live output can trigger cancellation before the command finishes', async () => {
  using f = tools(bash('printf ready; sleep 12'))
  const end = await f.run((e) => {
    if (e.type === 'tool_output' && e.delta.includes('ready')) f.abort.abort()
  })
  expect(end).toMatchObject({ status: 'interrupted' })
  expect(ends(f)[0]?.status).toBe('interrupted')
})

test('truncated output is readable in full from its session-relative file', async () => {
  using f = tools(bash("printf '%040000d' 1"))
  await f.run()
  const result = ends(f)[0]
  expect(result?.outputPath).toBe('outputs/call-1.txt')
  expect(result?.output.length).toBeLessThanOrEqual(30000)
  expect(result?.output).toContain('full output: outputs/call-1.txt')
  expect(readFileSync(join(f.sessionDir, 'outputs/call-1.txt'), 'utf8')).toContain(`${'0'.repeat(39999)}1`)
})

test('read can follow the output path from the previous step without escaping its session', async () => {
  const outputPath = 'outputs/call-1.txt'
  using f = fixture([
    { toolCalls: [read] },
    { toolCalls: [{ name: 'read', input: { path: outputPath, offset: 1500, limit: 1 } }] },
    { text: 'ok' },
  ])
  writeFileSync(join(f.cwd, path), 'a long line of content\n'.repeat(2000))
  expect(await f.run()).toMatchObject({ status: 'done', failures: 0 })
  expect(ends(f)[0]?.outputPath).toBe(outputPath)
  expect(ends(f)[1]?.output).toContain('  1500\t  1500\ta long line of content')
})

test('reused or unsuitable call IDs never overwrite an output', async () => {
  using f = fixture([
    { toolCalls: [{ ...read, callId: 'same' }] },
    {
      toolCalls: [
        { ...read, callId: 'same' },
        { ...read, callId: '../test' },
      ],
    },
    { text: 'ok' },
  ])
  writeFileSync(join(f.cwd, path), 'a'.repeat(40000))
  expect(await f.run()).toMatchObject({ failures: 0 })
  const outputs = ends(f).map((e) => e.outputPath)
  expect(new Set(outputs).size).toBe(3)
  for (const output of outputs) expect(output).toMatch(/^outputs\/[\w-]+\.txt$/)
  expect(existsSync(join(f.sessionDir, 'test.txt'))).toBe(false)
})

test('file tools resolve a symlinked home and refuse a session directory swapped for a link', async () => {
  using f = fixture()
  writeFileSync(join(f.cwd, path), 'content')
  const alias = join(f.root, 'alias')
  symlinkSync(f.root, alias)
  const ctx: ToolContext = {
    callId: 'call-1',
    sessionId: 'example',
    cwd: f.cwd,
    // A symlinked AGENTSHELL_HOME leaves the recorded session path non-canonical; file tools must still work.
    sessionDir: join(alias, 'home', 'sessions', 'example'),
    readRegistry: new Map(),
    signal: f.abort.signal,
    emit: () => {},
    requestApproval: async () => false,
  }
  expect(await toolPath(ctx, path)).toBe(join(f.cwd, path))
  expect(await toolPath(ctx, 'new.txt', true)).toBe(join(f.cwd, 'new.txt'))
  const swapped = join(alias, 'home', 'sessions', 'swapped')
  mkdirSync(join(f.root, 'elsewhere'))
  mkdirSync(dirname(swapped), { recursive: true })
  symlinkSync(join(f.root, 'elsewhere'), swapped)
  await expect(toolPath({ ...ctx, sessionDir: swapped }, path)).rejects.toThrow('changed on disk')
})
