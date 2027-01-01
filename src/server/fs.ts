import { randomBytes } from 'node:crypto'
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { chmod, mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'

import { z } from 'zod'
import { ApiError } from './http'

const isWindows = process.platform === 'win32'

export function readPrivateJson(path: string): unknown {
  if (isWindows) {
    // Windows has no POSIX owner/mode bits (chmod only toggles read-only), and O_NOFOLLOW is unavailable.
    // Refuse links and special files before opening, then verify the descriptor is still a regular file.
    const entry = lstatSync(path)
    if (entry.isSymbolicLink() || !entry.isFile()) throw new Error('Expected a private regular file.')
    const fd = openSync(path, constants.O_RDONLY)
    try {
      if (!fstatSync(fd).isFile()) throw new Error('Expected a private regular file.')
      return JSON.parse(readFileSync(fd, 'utf8'))
    } finally {
      closeSync(fd)
    }
  }
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const file = fstatSync(fd)
    if (!file.isFile() || (file.mode & 0o7777) !== 0o600 || file.uid !== process.getuid?.())
      throw new Error('Expected a private file owned by the current user.')
    return JSON.parse(readFileSync(fd, 'utf8'))
  } finally {
    closeSync(fd)
  }
}

/**
 * Write a file so a reader never sees a partial one: write a sibling temp file, set its mode, then rename it over.
 * Rename within one directory is atomic on POSIX, which is also what makes a crashed writer harmless.
 */
export async function writeFileAtomic(path: string, data: string | Uint8Array, mode: number = 0o600): Promise<void> {
  const dir = dirname(path)
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const tmp = join(dir, `.${basename(path)}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`)
  await writeFile(tmp, data, { mode })
  // writeFile's mode is masked by the umask; chmod sets the exact bits the caller asked for.
  await chmod(tmp, mode)
  // Windows returns a transient EPERM/EBUSY when another writer or a scanner briefly holds the destination.
  for (let attempt = 0; ; attempt++) {
    try {
      await rename(tmp, path)
      break
    } catch (err) {
      const code = err instanceof Error && 'code' in err ? err.code : undefined
      if ((code === 'EPERM' || code === 'EACCES' || code === 'EBUSY') && attempt < 20) {
        await new Promise((resolve) => setTimeout(resolve, 10))
        continue
      }
      await rm(tmp, { force: true })
      throw err
    }
  }
}

export function writeJsonAtomicSync(path: string, value: unknown) {
  const tmp = `${path}.${randomBytes(4).toString('hex')}.tmp`
  writeFileSync(tmp, JSON.stringify(value), { mode: 0o600, flag: 'wx' })
  replaceSync(tmp, path)
}

const owner = z.object({ pid: z.int().positive(), startedAt: z.number() })
export const lockBusy = (resource = 'session') => new ApiError('session_busy', `Another process owns this ${resource}.`)

// Windows can briefly refuse a rename while another reader or scanner holds the destination.
function replaceSync(from: string, to: string) {
  for (let attempt = 0; ; attempt++) {
    try {
      renameSync(from, to)
      return
    } catch (err) {
      const code = err instanceof Error && 'code' in err ? err.code : undefined
      if ((code === 'EPERM' || code === 'EACCES' || code === 'EBUSY') && attempt < 20) {
        Bun.sleepSync(10)
        continue
      }
      throw err
    }
  }
}

export function acquireLock(path: string, resource = 'session') {
  const lock = JSON.stringify({ pid: process.pid, startedAt: Date.now() })
  const create = () => writeFileSync(path, lock, { mode: 0o600, flag: 'wx' })
  try {
    create()
  } catch (err) {
    if (!(err instanceof Error && 'code' in err && err.code === 'EEXIST')) throw err
    // Only one contender may remove a stale lock. Recheck its owner after taking the guard.
    const guard = `${path}.reap`
    try {
      writeFileSync(guard, lock, { mode: 0o600, flag: 'wx' })
    } catch {
      throw lockBusy(resource)
    }
    try {
      const { pid } = owner.parse(JSON.parse(readFileSync(path, 'utf8')))
      try {
        process.kill(pid, 0)
        throw lockBusy(resource)
      } catch (cause) {
        if (!(cause instanceof Error && 'code' in cause && cause.code === 'ESRCH')) throw lockBusy(resource)
      }
      unlinkSync(path)
      create()
    } catch {
      throw lockBusy(resource)
    } finally {
      unlinkSync(guard)
    }
  }
  return lock
}

export function releaseLock(path: string, lock: string) {
  if (existsSync(path) && readFileSync(path, 'utf8') === lock) unlinkSync(path)
}
