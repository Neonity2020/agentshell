import { existsSync, mkdirSync, realpathSync, symlinkSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'
import { z } from 'zod'
import { killProcessTree, type Shell, type SpawnedShell, spawnShell } from './shell'

export const shellAccessSchema = z.enum(['workspace', 'disabled', 'full'])
export type ShellAccess = z.infer<typeof shellAccessSchema>

const within = (root: string, path: string) => {
  const rel = relative(root, path)
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`)
}

export function sandboxArgs(
  shell: Shell,
  cwd: string,
  scratch: string,
  command: string,
  platform = process.platform,
  runtime?: string,
) {
  if (platform === 'linux') {
    const args = [
      '/usr/bin/bwrap',
      '--unshare-all',
      '--die-with-parent',
      '--new-session',
      '--dev',
      '/dev',
      '--proc',
      '/proc',
      '--tmpfs',
      '/tmp',
    ]
    for (const dir of ['/usr', '/bin', '/sbin', '/lib', '/lib64', '/etc']) {
      if (existsSync(dir)) args.push('--ro-bind', dir, dir)
    }
    // The source is a private host directory; the sandbox gets its own writable /tmp.
    args.push('--bind', scratch, scratch, '--bind', cwd, cwd)
    if (runtime) args.push('--ro-bind', runtime, join(scratch, 'bin', 'bun'))
    args.push('--chdir', cwd, '--', shell.executable, ...shell.args(command))
    return args
  }
  if (platform === 'darwin') {
    const rule = (path: string) => `(subpath ${JSON.stringify(path)})`
    const writable = [cwd, scratch].map(rule).join(' ')
    const readable = [
      cwd,
      scratch,
      '/System',
      '/usr',
      '/bin',
      '/sbin',
      '/Library/Apple',
      '/Library/Developer',
      '/opt/homebrew',
      '/private/etc',
      '/dev',
    ]
      .map(rule)
      .join(' ')
    const profile = [
      '(version 1)',
      '(deny default)',
      '(allow process-exec process-fork)',
      '(allow sysctl-read)',
      '(allow file-read-metadata)',
      // dyld opens / while locating its shared cache. A subpath rule would expose the entire filesystem.
      '(allow file-read-data (literal "/"))',
      `(allow file-read* ${readable}${runtime ? ` (literal ${JSON.stringify(runtime)})` : ''})`,
      `(allow file-write* ${writable} (literal "/dev/null"))`,
    ].join('\n')
    return ['/usr/bin/sandbox-exec', '-p', profile, shell.executable, ...shell.args(command)]
  }
  throw new Error('Workspace shell sandbox is unavailable on this platform. Shell execution is disabled.')
}

export function workspaceShell(
  command: string,
  cwd: string,
  home: string,
  scratch: string,
  access: ShellAccess,
  env: Record<string, string | undefined>,
): SpawnedShell {
  if (access === 'disabled') throw new Error('Shell execution is disabled for this workspace.')
  if (access === 'full') return spawnShell(command, cwd, env)
  const root = realpathSync(cwd)
  const privateHome = realpathSync(home)
  // Never expose the private application state through a broad workspace mount.
  if (within(root, privateHome) || (within(privateHome, root) && dirname(root) !== join(privateHome, 'bots')))
    throw new Error('Shell sandbox cannot expose AgentShell private state.')
  const shell: Shell = {
    kind: 'posix',
    executable: '/bin/bash',
    args: (cmd) => ['--noprofile', '--norc', '-c', cmd],
    context: 'workspace bash',
  }
  // Do not inherit credentials, proxy settings, shell startup hooks or arbitrary runtime injection flags.
  const runtime = realpathSync(process.execPath)
  if (process.platform === 'linux' || process.platform === 'darwin') {
    mkdirSync(join(scratch, 'bin'))
    // Expose the application's trusted Bun runtime, not its entire installation or user home.
    if (process.platform === 'darwin') symlinkSync(runtime, join(scratch, 'bin', 'bun'))
  }
  const cleanEnv: Record<string, string | undefined> = {
    PATH: `${join(scratch, 'bin')}:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin`,
    HOME: scratch,
    TMPDIR: scratch,
    TMP: scratch,
    TEMP: scratch,
    LANG: env.LANG,
    LC_ALL: env.LC_ALL,
    TERM: env.TERM,
    GIT_CEILING_DIRECTORIES: env.GIT_CEILING_DIRECTORIES,
  }
  const args = sandboxArgs(shell, root, scratch, command, process.platform, runtime)
  if (!existsSync(args[0] ?? ''))
    throw new Error('Workspace shell sandbox is unavailable. Install the OS sandbox first.')
  const proc = Bun.spawn(args, {
    cwd: root,
    env: cleanEnv,
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
    detached: true,
  })
  return { proc, kill: () => killProcessTree(proc.pid) }
}
