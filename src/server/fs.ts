import { randomBytes } from 'node:crypto'
import { chmod, mkdir, rename, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'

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
  await rename(tmp, path)
}
