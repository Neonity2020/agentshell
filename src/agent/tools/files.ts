import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdir, open, readdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { z } from 'zod'
import { samePath } from '../shell'
import type { ToolContext } from '../types'

export const pathSchema = z
  .string()
  .min(1)
  .refine((path) => !path.includes('\0'), 'Invalid path')
export const changed = 'file changed on disk; read it again'

function missing(err: unknown) {
  return err instanceof Error && 'code' in err && err.code === 'ENOENT'
}

export async function toolPath(ctx: ToolContext, raw: string, create = false): Promise<string> {
  ctx.signal.throwIfAborted()
  const path = resolve(ctx.cwd, raw)
  let ancestor = path
  // A dangling symlink must fail realpath, not count as a new file.
  while (create && ancestor !== dirname(ancestor)) {
    try {
      await lstat(ancestor)
      break
    } catch (err) {
      if (!missing(err)) throw err
    }
    ancestor = dirname(ancestor)
  }
  const target = join(await realpath(ancestor), relative(ancestor, path))
  const inside = (root: string, path: string) => {
    const rel = relative(root, path)
    return !isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`)
  }
  const cwd = await realpath(ctx.cwd)
  // A home reached through a symlink makes ctx.sessionDir non-canonical by design; the recorded layout must still
  // name the same directory, which is what catches a session directory swapped for a link.
  const home = await realpath(dirname(dirname(ctx.sessionDir)))
  const session = await realpath(ctx.sessionDir)
  if (!samePath(session, join(home, 'sessions', basename(ctx.sessionDir))) || !samePath(cwd, ctx.cwd))
    throw new Error('Workspace or session changed on disk')
  const bot = inside(join(home, 'bots'), cwd) && dirname(cwd) === join(home, 'bots')
  if (inside(cwd, target) && (!inside(home, target) || bot) && !inside(target, home)) return target
  if (!create && ['outputs', 'attachments'].some((name) => inside(join(session, name), target))) return target
  throw new Error('Path outside the working directory or read-only session artifacts')
}

export async function readVersion(path: string) {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const info = await handle.stat()
    if (!info.isFile()) throw new Error('Expected a regular file')
    const bytes = await handle.readFile()
    const digest = createHash('sha256').update(bytes).digest('hex').slice(0, 16)
    return { bytes, version: `${info.mtimeMs}:${info.size}:${digest}`, mode: info.mode & 0o777 }
  } finally {
    await handle.close()
  }
}

export async function save(ctx: ToolContext, path: string, content: string) {
  if ((await toolPath(ctx, path, true)) !== path) throw new Error(changed)
  const previous = ctx.readRegistry.get(path)
  ctx.signal.throwIfAborted()
  if (previous === undefined) {
    await mkdir(dirname(path), { recursive: true })
    try {
      await writeFile(path, content, { flag: 'wx' })
    } catch (err) {
      if (err instanceof Error && 'code' in err && err.code === 'EEXIST') throw new Error(changed)
      throw err
    }
  } else {
    const current = await readVersion(path)
    if (previous !== current.version) throw new Error(changed)
    const tmp = join(dirname(path), `.${basename(path)}.${randomUUID()}.tmp`)
    await writeFile(tmp, content, { flag: 'wx', mode: current.mode })
    try {
      if ((await readVersion(path)).version !== previous) throw new Error(changed)
      ctx.signal.throwIfAborted()
      await rename(tmp, path)
    } finally {
      await rm(tmp, { force: true })
    }
  }
  const saved = await readVersion(path)
  if (!saved.bytes.equals(Buffer.from(content))) throw new Error(changed)
  ctx.readRegistry.set(path, saved.version)
}

export async function* walk(dir: string, signal: AbortSignal): AsyncGenerator<string> {
  if ((await stat(dir)).isFile()) {
    yield dir
    return
  }
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    signal.throwIfAborted()
    if (entry.name === '.git' || entry.name === 'node_modules') continue
    const path = join(dir, entry.name)
    if (entry.isDirectory()) yield* walk(path, signal)
    else if (entry.isFile()) yield path
  }
}
