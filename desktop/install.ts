import { spawn } from 'node:child_process'
import { existsSync, renameSync, rmSync } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import { z } from 'zod'

const noNull = (value: string) => !value.includes('\0')
const absolutePath = z
  .string()
  .min(1)
  .refine((value) => noNull(value) && isAbsolute(value))
const relativeExecutable = z
  .string()
  .min(1)
  .refine((value) => {
    if (!noNull(value) || isAbsolute(value) || /^[A-Za-z]:/.test(value)) return false
    return value.split(/[\\/]/).every((part) => part !== '' && part !== '.' && part !== '..')
  })

const installerArgsSchema = z.strictObject({
  oldPid: z
    .string()
    .regex(/^\d+$/)
    .transform((value) => Number(value))
    .pipe(z.int().positive()),
  target: absolutePath,
  staged: absolutePath,
  stagingRoot: absolutePath,
  executable: relativeExecutable,
  backup: absolutePath,
  userData: absolutePath.optional(),
})

export type InstallerArgs = z.infer<typeof installerArgsSchema>

export function parseInstallerArgs(argv: string[]): InstallerArgs {
  const names: Record<string, string> = {
    '--old-pid': 'oldPid',
    '--target': 'target',
    '--staged': 'staged',
    '--staging-root': 'stagingRoot',
    '--executable': 'executable',
    '--backup': 'backup',
    '--user-data': 'userData',
  }
  const raw: Record<string, string> = {}
  for (let index = 0; index < argv.length; index += 2) {
    const flag = argv[index]
    const value = argv[index + 1]
    if (flag === undefined || value === undefined) throw new Error('Invalid installer arguments.')
    const name = names[flag]
    if (name === undefined || Object.hasOwn(raw, name)) throw new Error('Invalid installer arguments.')
    raw[name] = value
  }
  const parsed = installerArgsSchema.safeParse(raw)
  if (!parsed.success) throw new Error('Invalid installer arguments.')
  return parsed.data
}

export interface LaunchHandle {
  exited(): boolean
  kill(): void
}

export type LaunchFn = (executablePath: string, args: string[]) => LaunchHandle

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function defaultProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
    return code !== 'ESRCH'
  }
}

function defaultLaunch(executablePath: string, args: string[]): LaunchHandle {
  let exited = false
  let child: ReturnType<typeof spawn>
  try {
    child = spawn(executablePath, args, {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      cwd: dirname(executablePath),
    })
  } catch {
    return { exited: () => true, kill: () => {} }
  }
  child.once('exit', () => {
    exited = true
  })
  child.once('error', () => {
    exited = true
  })
  child.unref()
  return {
    exited: () => exited || child.exitCode !== null || child.signalCode !== null,
    kill: () => {
      try {
        child.kill()
      } catch {
        // The process already exited.
      }
    },
  }
}

export interface WaitForExitOptions {
  timeoutMs: number
  pollMs?: number
  isAlive?: (pid: number) => boolean
  sleep?: (ms: number) => Promise<void>
}

export async function waitForExit(pid: number, options: WaitForExitOptions): Promise<boolean> {
  const isAlive = options.isAlive ?? defaultProcessAlive
  const sleep = options.sleep ?? defaultSleep
  const pollMs = options.pollMs ?? 100
  const deadline = Date.now() + options.timeoutMs
  for (;;) {
    if (!isAlive(pid)) return true
    if (Date.now() >= deadline) return false
    const remaining = deadline - Date.now()
    await sleep(Math.min(pollMs, Math.max(1, remaining)))
  }
}

export interface InstallUpdateOptions extends InstallerArgs {
  waitTimeoutMs?: number
  pollMs?: number
  launchGraceMs?: number
  isAlive?: (pid: number) => boolean
  sleep?: (ms: number) => Promise<void>
  launch?: LaunchFn
}

export interface InstallUpdateResult {
  ok: boolean
  restored: boolean
}

function cleanupDirectory(path: string): void {
  try {
    rmSync(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  } catch {
    // Leftover backups never block the restored or installed application from running.
  }
}

function insideDirectory(parent: string, child: string): boolean {
  const trimmed = parent.replace(/[\\/]+$/, '')
  return child === trimmed || child.startsWith(`${trimmed}/`) || child.startsWith(`${trimmed}\\`)
}

async function renameWithRetry(
  from: string,
  to: string,
  sleep: (ms: number) => Promise<void>,
  attempts = 5,
): Promise<boolean> {
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      renameSync(from, to)
      return true
    } catch {
      if (attempt === attempts - 1) return false
      await sleep(200)
    }
  }
  return false
}

export async function installUpdate(options: InstallUpdateOptions): Promise<InstallUpdateResult> {
  const sleep = options.sleep ?? defaultSleep
  const isAlive = options.isAlive ?? defaultProcessAlive
  const launch = options.launch ?? defaultLaunch
  const launchGraceMs = options.launchGraceMs ?? 2000
  const exited = await waitForExit(options.oldPid, {
    timeoutMs: options.waitTimeoutMs ?? 30_000,
    pollMs: options.pollMs,
    isAlive,
    sleep,
  })
  if (!exited) return { ok: false, restored: false }
  if (!existsSync(options.staged)) return { ok: false, restored: false }
  if (dirname(options.target) !== dirname(options.backup)) return { ok: false, restored: false }
  const hadTarget = existsSync(options.target)
  if (hadTarget) {
    if (existsSync(options.backup)) return { ok: false, restored: false }
    if (!(await renameWithRetry(options.target, options.backup, sleep))) {
      return { ok: false, restored: false }
    }
  }
  if (!(await renameWithRetry(options.staged, options.target, sleep))) {
    let restored = false
    if (hadTarget) {
      // Keep the backup in place when restoring the old install fails.
      restored = await renameWithRetry(options.backup, options.target, sleep)
    }
    return { ok: false, restored }
  }
  if (insideDirectory(options.stagingRoot, options.staged)) cleanupDirectory(options.stagingRoot)
  const launchArgs = options.userData ? [`--user-data-dir=${options.userData}`] : []
  const executablePath = join(options.target, options.executable)
  let handle: LaunchHandle
  try {
    handle = launch(executablePath, launchArgs)
  } catch {
    handle = { exited: () => true, kill: () => {} }
  }
  await sleep(launchGraceMs)
  if (!handle.exited()) {
    if (hadTarget) cleanupDirectory(options.backup)
    return { ok: true, restored: false }
  }
  handle.kill()
  let restored = false
  if (hadTarget) {
    const failedPath = `${options.backup}.failed`
    try {
      if (existsSync(options.target)) await renameWithRetry(options.target, failedPath, sleep)
      if (existsSync(options.backup)) {
        restored = await renameWithRetry(options.backup, options.target, sleep)
      }
      cleanupDirectory(failedPath)
    } catch {
      // Leave backup and failed directories beside the installation for manual recovery.
    }
  } else {
    cleanupDirectory(options.target)
  }
  if (restored) {
    try {
      launch(executablePath, launchArgs)
    } catch {
      // The old files are restored even if relaunching them also fails.
    }
  }
  return { ok: false, restored }
}

if (import.meta.main) {
  try {
    const args = parseInstallerArgs(process.argv.slice(2))
    const result = await installUpdate(args)
    process.exit(result.ok ? 0 : 1)
  } catch {
    console.error('[agentshell] Could not install the update.')
    process.exit(1)
  }
}
