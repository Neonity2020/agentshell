import { expect, test } from 'bun:test'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { sandboxArgs } from '../../src/agent/sandbox'
import { fixture } from './fixture'

const shell = { kind: 'posix' as const, executable: '/bin/bash', args: (cmd: string) => ['-c', cmd], context: 'bash' }
const bash = (command: string) => ({ name: 'bash', input: { command, description: 'Check sandbox' } })
const result = (f: ReturnType<typeof fixture>) => f.events.find((e) => e.type === 'tool_end')

test('workspace launch arguments isolate Linux namespaces and Mac filesystem permissions', () => {
  const linux = sandboxArgs(shell, '/example/work', '/example/temp', 'echo hi', 'linux')
  expect(linux).toContain('--unshare-all')
  expect(linux).toContain('--die-with-parent')
  expect(sandboxArgs(shell, '/example/work', '/example/temp', 'echo hi', 'linux', '/trusted/bun')).toContain(
    '/trusted/bun',
  )
  expect(linux.slice(-9)).toEqual([
    '--bind',
    '/example/work',
    '/example/work',
    '--chdir',
    '/example/work',
    '--',
    '/bin/bash',
    '-c',
    'echo hi',
  ])
  const mac = sandboxArgs(shell, '/example/work', '/example/temp', 'echo hi', 'darwin')
  expect(mac[0]).toBe('/usr/bin/sandbox-exec')
  expect(mac[2]).toContain('(deny default)')
  expect(mac[2]).toContain('(allow file-read-data (literal "/"))')
  expect(mac[2]).not.toContain('(subpath "/")')
  expect(mac[2]).toContain('(allow file-write* (subpath "/example/work") (subpath "/example/temp")')
  expect(mac[2]).not.toContain('(allow network')
  expect(() => sandboxArgs(shell, '/work', '/temp', 'echo hi', 'win32')).toThrow()
})

test('disabled shell refuses even in auto approval mode', async () => {
  using f = fixture([{ toolCalls: [bash('echo nope > denied.txt')] }, { text: 'done' }])
  f.input.deps.shellAccess = 'disabled'
  await f.run()
  expect(result(f)).toMatchObject({ isError: true, output: expect.stringContaining('disabled') })
  expect(existsSync(join(f.cwd, 'denied.txt'))).toBe(false)
})

test.if(process.platform === 'darwin')('default macOS sandbox starts Bash, system tools and Bun', async () => {
  const command = 'printf ready > "$TMPDIR/check" && /bin/cat "$TMPDIR/check" > ready.txt && bun --version'
  using f = fixture([{ toolCalls: [bash(command)] }, { text: 'done' }])
  delete f.input.deps.shellAccess
  await f.run()
  expect(result(f)).toMatchObject({ isError: false, exitCode: 0, output: expect.stringContaining(Bun.version) })
  expect(readFileSync(join(f.cwd, 'ready.txt'), 'utf8')).toBe('ready')
})

test('workspace shell isolates host files outside the workspace or fails closed', async () => {
  // A Linux fixture under /tmp can write to a private tmpfs at the same path. Only the host copy must stay untouched.
  const command = 'echo inside > safe.txt; echo forbidden > ../changed.txt; cat ../outside.txt > copy.txt 2>/dev/null'
  using f = fixture([{ toolCalls: [bash(command)] }, { text: 'done' }])
  const outside = join(f.root, 'outside.txt')
  writeFileSync(outside, 'outside-sentinel')
  delete f.input.deps.shellAccess
  await f.run()
  expect(existsSync(join(f.root, 'changed.txt'))).toBe(false)
  expect(readFileSync(outside, 'utf8')).toBe('outside-sentinel')
  expect(result(f)).toMatchObject({ isError: true })
  if (process.platform === 'darwin' || existsSync(join(f.cwd, 'safe.txt'))) {
    expect(readFileSync(join(f.cwd, 'safe.txt'), 'utf8')).toBe('inside\n')
    expect(readFileSync(join(f.cwd, 'copy.txt'), 'utf8')).toBe('')
  } else {
    // Some CI hosts prohibit user namespaces; prove the command never ran rather than using a weaker fallback.
    expect(result(f)).toMatchObject({ isError: true, output: expect.stringMatching(/sandbox|bwrap|permitted/i) })
  }
})

test('session internals cannot be read or modified; saved artifacts remain read-only', async () => {
  using f = fixture([])
  const internal = join(f.sessionDir, 'transcript.json')
  const artifacts = join(f.sessionDir, 'outputs')
  mkdirSync(artifacts)
  const artifact = join(artifacts, 'saved.txt')
  writeFileSync(internal, 'private')
  writeFileSync(artifact, 'visible')
  const attempts = [
    { name: 'read', input: { path: internal } },
    { name: 'read', input: { path: artifact } },
    { name: 'write', input: { path: artifact, content: 'changed' } },
    { name: 'edit', input: { path: artifact, oldText: 'visible', newText: 'changed' } },
  ]
  // Direct tool invocation isolates path policy from provider step scheduling.
  const results: { isError?: boolean }[] = []
  for (const [index, call] of attempts.entries()) {
    const tool = f.input.tools.find((t) => t.name === call.name)
    if (!tool) throw new Error('Missing tool')
    try {
      results.push(
        await tool.execute(call.input, {
          callId: String(index),
          sessionId: 'example',
          cwd: f.cwd,
          sessionDir: f.sessionDir,
          readRegistry: new Map(),
          signal: f.abort.signal,
          emit: () => {},
          requestApproval: async () => false,
        }),
      )
    } catch {
      results.push({ isError: true })
    }
  }
  expect(results.map((r) => !!r.isError)).toEqual([true, false, true, true])
  expect(readFileSync(artifact, 'utf8')).toBe('visible')
})
