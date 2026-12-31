import { randomUUID } from 'node:crypto'
import { readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'

const isWindows = process.platform === 'win32'

function isFile(path: string) {
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}

function programFilesGitRoots() {
  if (!isWindows) return []
  const bases = [
    process.env.ProgramFiles,
    process.env['ProgramFiles(x86)'],
    process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'Programs') : undefined,
  ].filter((base): base is string => Boolean(base))
  return bases.map((base) => join(base, 'Git'))
}

function gitRoots() {
  const roots = new Set(programFilesGitRoots())
  const git = Bun.which('git')
  if (git && isWindows) {
    // cmd/git.exe and bin/git.exe both sit two levels below the Git for Windows root.
    roots.add(dirname(dirname(git)))
  }
  return [...roots]
}

/** git.exe on PATH or in a standard Git for Windows install, so checkpoints work when launched from Explorer. */
export function findGit() {
  const override = process.env.AGENTSHELL_GIT?.trim()
  if (override === '-') return null
  if (override) return isFile(override) ? override : (Bun.which(override) ?? null)
  const found = Bun.which('git')
  if (found) return found
  if (!isWindows) return null
  for (const root of gitRoots()) {
    for (const relative of ['cmd/git.exe', 'bin/git.exe', 'mingw64/bin/git.exe']) {
      const candidate = join(root, relative)
      if (isFile(candidate)) return candidate
    }
  }
  return null
}

export interface Shell {
  kind: 'posix' | 'git-bash' | 'powershell' | 'cmd'
  executable: string
  args(command: string): string[]
  /** Shown verbatim in the model's environment block. */
  context: string
}

function bashShell(kind: 'git-bash' | 'posix', executable: string): Shell {
  return {
    kind,
    executable,
    args: (command) => ['-lc', command],
    context: `${executable} (commands run in bash -lc)`,
  }
}

function powershellShell(executable: string): Shell {
  return {
    kind: 'powershell',
    executable,
    // Redirected Windows PowerShell defaults to the OEM code page; force UTF-8 so tool output stays readable.
    args: (command) => [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-Command',
      `[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new(); ${command}`,
    ],
    context: `${executable} (commands run in PowerShell)`,
  }
}

function cmdShell(executable: string): Shell {
  // cmd.exe misparses its own switches when argv[0] contains forward slashes.
  const path = isWindows ? executable.replaceAll('/', '\\') : executable
  return {
    kind: 'cmd',
    executable: path,
    args: (command) => ['/d', '/s', '/c', `chcp 65001>nul & ${command}`],
    context: `${path} (commands run in cmd /c)`,
  }
}

function windowsPowerShell() {
  const root = process.env.SystemRoot ?? 'C:\\Windows'
  const builtin = join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  if (isFile(builtin)) return builtin
  return Bun.which('pwsh.exe') ?? Bun.which('pwsh') ?? null
}

function explicitShell(value: string | undefined): Shell | undefined {
  if (!value) return undefined
  const executable = isFile(value) ? value : Bun.which(value)
  if (!executable) return undefined
  const name = basename(executable).toLowerCase()
  if (name === 'powershell.exe' || name === 'powershell' || name === 'pwsh.exe' || name === 'pwsh')
    return powershellShell(executable)
  if (name === 'cmd.exe' || name === 'cmd') return cmdShell(executable)
  return bashShell(isWindows ? 'git-bash' : 'posix', executable)
}

function windowsBash() {
  for (const root of gitRoots()) {
    for (const relative of ['bin/bash.exe', 'usr/bin/bash.exe']) {
      const candidate = join(root, relative)
      if (isFile(candidate)) return candidate
    }
  }
  const onPath = Bun.which('bash')
  // System32\bash.exe is the WSL launcher, not a bash that can run a Windows cwd without a distro.
  if (onPath && !/[\\/]system32[\\/]bash\.exe$/i.test(onPath)) return onPath
  for (const candidate of ['C:\\msys64\\usr\\bin\\bash.exe', 'C:\\cygwin64\\bin\\bash.exe'])
    if (isFile(candidate)) return candidate
  return null
}

/** The shell used by the `bash` tool and reported in the environment block. */
export function resolveShell(): Shell {
  const override = explicitShell(process.env.AGENTSHELL_SHELL)
  if (override) return override
  if (!isWindows) return bashShell('posix', process.env.SHELL ?? 'bash')
  const bash = windowsBash()
  if (bash) return bashShell('git-bash', bash)
  const powershell = windowsPowerShell()
  if (powershell) return powershellShell(powershell)
  return cmdShell(process.env.ComSpec ?? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'cmd.exe'))
}

export interface SpawnedShell {
  proc: Bun.Subprocess<'ignore', 'pipe', 'pipe'>
  /** Kills the shell and everything it started. Idempotent. */
  kill(): void
}

function gitKillExecutable(executable: string) {
  const dir = dirname(executable)
  for (const candidate of [
    join(dir, 'kill.exe'),
    join(dir, '..', 'usr', 'bin', 'kill.exe'),
    join(dir, '..', '..', 'usr', 'bin', 'kill.exe'),
  ])
    if (isFile(candidate)) return candidate
  return null
}

export function spawnShell(command: string, cwd: string, env: Record<string, string | undefined>): SpawnedShell {
  const shell = resolveShell()
  if (shell.kind !== 'git-bash') {
    const proc = Bun.spawn([shell.executable, ...shell.args(command)], {
      cwd,
      env,
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
      windowsHide: true,
      // POSIX commands lead their own process group so a timeout reaches everything they started.
      ...(isWindows ? {} : { detached: true }),
    })
    return { proc, kill: () => killProcessTree(proc.pid) }
  }
  // Git Bash is MSYS: its fork helper exits, so Windows PPIDs do not form a tree and taskkill /T misses `sleep`.
  // The shell writes its MSYS pid to a private file; MSYS `kill -<pgid>` reaches every process in that group.
  const pgidFile = join(tmpdir(), `agentshell-${randomUUID()}.pgid`)
  const killExe = gitKillExecutable(shell.executable)
  const proc = Bun.spawn(
    [shell.executable, '-lc', 'printf "%s" "$$" > "$AGENTSHELL_SHELL_PGID"; eval -- "$AGENTSHELL_SHELL_COMMAND"'],
    {
      cwd,
      env: { ...env, AGENTSHELL_SHELL_PGID: pgidFile, AGENTSHELL_SHELL_COMMAND: command },
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
      windowsHide: true,
    },
  )
  let done = false
  const cleanup = () => {
    if (done) return
    done = true
    rmSync(pgidFile, { force: true })
  }
  void proc.exited.then(cleanup, cleanup)
  let killed = false
  return {
    proc,
    kill() {
      if (killed) return
      killed = true
      let pgid = ''
      try {
        pgid = readFileSync(pgidFile, 'utf8').trim()
      } catch {
        // The shell may not have written its pid yet; fall through to taskkill on the Windows pid.
      }
      if (/^\d+$/.test(pgid) && killExe) {
        try {
          const result = Bun.spawnSync([killExe, '-s', 'KILL', '--', `-${pgid}`], {
            stdin: 'ignore',
            stdout: 'ignore',
            stderr: 'ignore',
            windowsHide: true,
          })
          if (result.exitCode === 0) {
            cleanup()
            return
          }
        } catch {
          // Fall through to taskkill.
        }
      }
      cleanup()
      killProcessTree(proc.pid)
    },
  }
}

/** Kills a shell and every child it started (process group on POSIX, taskkill /T elsewhere). */
export function killProcessTree(pid: number) {
  if (!Number.isInteger(pid) || pid <= 0) return
  if (isWindows) {
    const taskkill = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe')
    try {
      Bun.spawnSync([taskkill, '/PID', String(pid), '/T', '/F'], {
        stdin: 'ignore',
        stdout: 'ignore',
        stderr: 'ignore',
        windowsHide: true,
      })
      return
    } catch {
      // Fall through to killing at least the shell itself.
    }
    try {
      process.kill(pid, 'SIGKILL')
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ESRCH'))
        console.warn('[agentshell] Could not terminate a command.')
    }
    return
  }
  try {
    process.kill(-pid, 'SIGKILL')
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ESRCH') return
    try {
      process.kill(pid, 'SIGKILL')
    } catch (fallback) {
      if (!(fallback instanceof Error && 'code' in fallback && fallback.code === 'ESRCH'))
        console.warn('[agentshell] Could not terminate a command.')
    }
  }
}

/** Windows paths are case-insensitive, so canonicalize before comparing directories. */
export function samePath(a: string, b: string) {
  return isWindows ? a.toLowerCase() === b.toLowerCase() : a === b
}
