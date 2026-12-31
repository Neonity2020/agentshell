import { expect, test } from 'bun:test'
import { resolve } from 'node:path'
import { resolveShell, spawnShell } from '../../src/agent/shell'

test('Windows shell overrides run PowerShell and cmd with UTF-8 output', async () => {
  if (process.platform !== 'win32') return
  const previous = process.env.AGENTSHELL_SHELL
  const run = async (shellPath: string, command: string) => {
    process.env.AGENTSHELL_SHELL = shellPath
    const shell = resolveShell()
    const { proc } = spawnShell(command, resolve('src/agent'), process.env)
    const [stdout, stderr, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ])
    return { shell, stdout: stdout.replaceAll('\r\n', '\n'), stderr, code }
  }
  try {
    const powershell = `${process.env.SystemRoot ?? 'C:\\Windows'}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`
    const ps = await run(powershell, "Write-Output 'fallback-ok'; Write-Output '中文'")
    expect(ps.shell.kind).toBe('powershell')
    expect(ps.shell.context).toContain('PowerShell')
    expect(ps).toMatchObject({ stdout: 'fallback-ok\n中文\n', stderr: '', code: 0 })

    const cmd = `${process.env.ComSpec ?? 'C:\\Windows\\System32\\cmd.exe'}`.replaceAll('/', '\\')
    const shell = await run(cmd, 'echo cmd-ok')
    expect(shell.shell.kind).toBe('cmd')
    expect(shell.shell.context).toContain('cmd /c')
    expect(shell).toMatchObject({ stdout: 'cmd-ok\n', stderr: '', code: 0 })
  } finally {
    if (previous === undefined) delete process.env.AGENTSHELL_SHELL
    else process.env.AGENTSHELL_SHELL = previous
  }
})
