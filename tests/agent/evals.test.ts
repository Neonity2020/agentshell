import { expect, test } from 'bun:test'
import { join } from 'node:path'
import { fixture } from './fixture'

test('offline evals report all ten tasks even after setup and assertion failures', async () => {
  using f = fixture()
  const failures = `
    import { tasks } from './evals/tasks'
    Object.defineProperty(tasks[0], 'files', { get() { throw new Error('Setup failed') } })
    tasks[1].check = () => { throw new Error('Assertion failed') }
    await import('./evals/run')
  `
  for (const fail of [false, true]) {
    const args = fail ? ['-e', failures] : ['evals/run.ts']
    const proc = Bun.spawn([process.execPath, ...args], {
      cwd: join(import.meta.dir, '../..'),
      env: { PATH: process.env.PATH, AGENTSHELL_HOME: f.home, AGENTSHELL_SHELL: process.env.AGENTSHELL_SHELL },
      stdout: 'pipe',
      stderr: 'pipe',
    })
    const report = await new Response(proc.stdout).text()
    expect(await proc.exited).toBe(fail ? 1 : 0)
    expect(report.match(/^(PASS|FAIL) /gm)).toHaveLength(10)
    expect(report).toContain(fail ? 'Passed 8/10 (80.0%)' : 'Passed 10/10 (100.0%)')
    if (fail) expect(report).toContain('FAIL  0 steps  0.0 ms')
    expect(report).toMatch(/Average \d+\.\d steps · \$0\.00 · \d+\.\d ms/)
    expect((await new Response(proc.stderr).text()).trim()).toBe(fail ? 'Setup failed\n  Assertion failed' : '')
  }
}, 30000)
