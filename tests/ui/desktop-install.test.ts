import { expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type InstallUpdateOptions, installUpdate, parseInstallerArgs, waitForExit } from '../../desktop/install'
import { installerArgs } from '../../desktop/update'

function withTemp(run: (root: string) => Promise<void> | void) {
  const root = mkdtempSync(join(tmpdir(), 'agentshell-install-'))
  const done = async () => {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
  return Promise.resolve()
    .then(() => run(root))
    .finally(done)
}

function writeTree(directory: string, files: Record<string, string>) {
  mkdirSync(directory, { recursive: true })
  for (const [path, content] of Object.entries(files)) {
    const full = join(directory, path)
    mkdirSync(join(full, '..'), { recursive: true })
    writeFileSync(full, content)
  }
}

test('installer arguments parse and validate all flags', async () =>
  withTemp((root) => {
    const input = {
      oldPid: 4242,
      target: join(root, 'AgentShell.app'),
      staged: join(root, 'stage', 'AgentShell.app'),
      stagingRoot: join(root, 'stage'),
      executable: 'Contents/MacOS/AgentShell',
      backup: join(root, '.agentshell-backup'),
      userData: join(root, 'userData'),
    }
    expect(parseInstallerArgs(installerArgs(input))).toEqual(input)
    const { userData: _userData, ...withoutUserData } = input
    expect(parseInstallerArgs(installerArgs(input).slice(0, -2))).toEqual(withoutUserData)

    const bad = [
      ['--old-pid', '0'],
      ['--old-pid', 'abc'],
      ['--old-pid', '12', '--target', 'relative/path'],
      ['--old-pid', '12', '--target', join(root, 'a\0b')],
      [
        '--old-pid',
        '12',
        '--target',
        join(root, 't'),
        '--staged',
        join(root, 's'),
        '--staging-root',
        join(root, 'r'),
        '--executable',
        '../bin/app',
        '--backup',
        join(root, 'b'),
      ],
      ['--old-pid', '12', '--unknown', 'x'],
      ['--old-pid', '12', '--old-pid', '13'],
      ['--old-pid'],
    ]
    for (const argv of bad) expect(() => parseInstallerArgs(argv)).toThrow()
  }))

test('waitForExit polls until the old process is gone and times out otherwise', async () => {
  expect(await waitForExit(42, { timeoutMs: 50, isAlive: () => false })).toBe(true)
  let calls = 0
  const waited = await waitForExit(42, {
    timeoutMs: 1000,
    pollMs: 1,
    isAlive: () => {
      calls++
      return calls < 3
    },
    sleep: async () => {},
  })
  expect(waited).toBe(true)
  expect(calls).toBe(3)
  expect(await waitForExit(42, { timeoutMs: 0, isAlive: () => true })).toBe(false)
})

test('installUpdate replaces the old app after the old process exits', async () =>
  withTemp(async (root) => {
    const target = join(root, 'AgentShell.app')
    const stagingRoot = join(root, '.agentshell-update-test')
    const staged = join(stagingRoot, 'AgentShell.app')
    const backup = join(root, '.agentshell-backup-test')
    const userData = join(root, 'userData')
    writeTree(target, { 'old.txt': 'old', 'bin/app': 'old executable' })
    writeTree(staged, { 'new.txt': 'new', 'bin/app': 'new executable' })
    const launches: Array<{ exe: string; args: string[] }> = []
    let alive = 2
    const result = await installUpdate({
      oldPid: 4242,
      target,
      staged,
      stagingRoot,
      executable: 'bin/app',
      backup,
      userData,
      isAlive: () => --alive > 0,
      sleep: async () => {},
      launch: (exe, args) => {
        launches.push({ exe, args })
        return { exited: () => false, kill: () => {} }
      },
    })
    expect(result).toEqual({ ok: true, restored: false })
    expect(existsSync(join(target, 'new.txt'))).toBe(true)
    expect(existsSync(join(target, 'old.txt'))).toBe(false)
    expect(existsSync(backup)).toBe(false)
    expect(existsSync(stagingRoot)).toBe(false)
    expect(launches).toEqual([{ exe: join(target, 'bin/app'), args: [`--user-data-dir=${userData}`] }])
  }))

test('installUpdate restores the old app when the new version fails to start', async () =>
  withTemp(async (root) => {
    const target = join(root, 'AgentShell.app')
    const stagingRoot = join(root, '.agentshell-update-test')
    const staged = join(stagingRoot, 'AgentShell.app')
    const backup = join(root, '.agentshell-backup-test')
    writeTree(target, { 'old.txt': 'old', 'bin/app': 'old executable' })
    writeTree(staged, { 'new.txt': 'new', 'bin/app': 'new executable' })
    const launches: string[] = []
    let killed = 0
    const result = await installUpdate({
      oldPid: 4242,
      target,
      staged,
      stagingRoot,
      executable: 'bin/app',
      backup,
      userData: join(root, 'userData'),
      isAlive: () => false,
      sleep: async () => {},
      launch: (exe) => {
        launches.push(exe)
        if (launches.length === 1) {
          return {
            exited: () => true,
            kill: () => {
              killed++
            },
          }
        }
        return { exited: () => false, kill: () => {} }
      },
    })
    expect(result).toEqual({ ok: false, restored: true })
    expect(existsSync(join(target, 'old.txt'))).toBe(true)
    expect(existsSync(join(target, 'new.txt'))).toBe(false)
    expect(existsSync(backup)).toBe(false)
    expect(existsSync(`${backup}.failed`)).toBe(false)
    expect(existsSync(stagingRoot)).toBe(false)
    expect(killed).toBe(1)
    expect(launches).toHaveLength(2)
  }))

test('installUpdate restores the old app when launching throws', async () =>
  withTemp(async (root) => {
    const target = join(root, 'AgentShell.app')
    const stagingRoot = join(root, '.agentshell-update-test')
    const staged = join(stagingRoot, 'AgentShell.app')
    const backup = join(root, '.agentshell-backup-test')
    writeTree(target, { 'old.txt': 'old' })
    writeTree(staged, { 'new.txt': 'new' })
    const result = await installUpdate({
      oldPid: 4242,
      target,
      staged,
      stagingRoot,
      executable: 'bin/app',
      backup,
      isAlive: () => false,
      sleep: async () => {},
      launch: () => {
        throw new Error('cannot launch')
      },
    })
    expect(result).toEqual({ ok: false, restored: true })
    expect(existsSync(join(target, 'old.txt'))).toBe(true)
    expect(existsSync(join(target, 'new.txt'))).toBe(false)
    expect(existsSync(backup)).toBe(false)
  }))

test('installUpdate leaves the current version alone when waiting or validation fails', async () =>
  withTemp(async (root) => {
    const target = join(root, 'AgentShell.app')
    const stagingRoot = join(root, '.agentshell-update-test')
    const staged = join(stagingRoot, 'AgentShell.app')
    const backup = join(root, '.agentshell-backup-test')
    writeTree(target, { 'old.txt': 'old' })
    writeTree(staged, { 'new.txt': 'new' })
    const launch = () => {
      throw new Error('should not launch')
    }

    const timedOut = await installUpdate({
      oldPid: 4242,
      target,
      staged,
      stagingRoot,
      executable: 'bin/app',
      backup,
      waitTimeoutMs: 0,
      isAlive: () => true,
      sleep: async () => {},
      launch,
    })
    expect(timedOut).toEqual({ ok: false, restored: false })
    expect(existsSync(join(target, 'old.txt'))).toBe(true)
    expect(existsSync(staged)).toBe(true)

    const missingStage = join(stagingRoot, 'missing.app')
    const missing = await installUpdate({
      oldPid: 4242,
      target,
      staged: missingStage,
      stagingRoot,
      executable: 'bin/app',
      backup,
      isAlive: () => false,
      sleep: async () => {},
      launch,
    })
    expect(missing).toEqual({ ok: false, restored: false })
    expect(existsSync(join(target, 'old.txt'))).toBe(true)

    mkdirSync(backup)
    const existingBackup = await installUpdate({
      oldPid: 4242,
      target,
      staged,
      stagingRoot,
      executable: 'bin/app',
      backup,
      isAlive: () => false,
      sleep: async () => {},
      launch,
    })
    expect(existingBackup).toEqual({ ok: false, restored: false })
    expect(existsSync(join(target, 'old.txt'))).toBe(true)
    expect(existsSync(staged)).toBe(true)
    rmSync(backup, { recursive: true, force: true })

    const foreignBackup = join(root, 'other', 'backup')
    mkdirSync(join(root, 'other'))
    const foreign = await installUpdate({
      oldPid: 4242,
      target,
      staged,
      stagingRoot,
      executable: 'bin/app',
      backup: foreignBackup,
      isAlive: () => false,
      sleep: async () => {},
      launch,
    })
    expect(foreign).toEqual({ ok: false, restored: false })
    expect(existsSync(join(target, 'old.txt'))).toBe(true)
    expect(existsSync(staged)).toBe(true)
  }))

test('installUpdate supports a fresh target and skips the backup cleanup when none existed', async () =>
  withTemp(async (root) => {
    const target = join(root, 'AgentShell.app')
    const stagingRoot = join(root, '.agentshell-update-test')
    const staged = join(stagingRoot, 'AgentShell.app')
    const backup = join(root, '.agentshell-backup-test')
    writeTree(staged, { 'new.txt': 'new' })
    const launches: Array<{ exe: string; args: string[] }> = []
    const result = await installUpdate({
      oldPid: 4242,
      target,
      staged,
      stagingRoot,
      executable: 'bin/app',
      backup,
      isAlive: () => false,
      sleep: async () => {},
      launch: (exe, args) => {
        launches.push({ exe, args })
        return { exited: () => false, kill: () => {} }
      },
    } satisfies InstallUpdateOptions)
    expect(result).toEqual({ ok: true, restored: false })
    expect(existsSync(join(target, 'new.txt'))).toBe(true)
    expect(existsSync(backup)).toBe(false)
    expect(launches).toEqual([{ exe: join(target, 'bin/app'), args: [] }])
  }))
