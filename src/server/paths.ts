import { randomUUID } from 'node:crypto'
import { constants, lstatSync, realpathSync, writeFileSync } from 'node:fs'
import { open, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, extname, join, resolve, sep } from 'node:path'
import { attachmentPath, type ImageInput, MAX_IMAGE, type QueuedEntry } from '../shared/protocol'
import { ApiError } from './http'
import type { SessionStore } from './store'

const images = new Map([
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.png', 'image/png'],
  ['.gif', 'image/gif'],
  ['.webp', 'image/webp'],
])
const forbidden = () => new ApiError('forbidden', 'File is outside this session.')
const missing = () => new ApiError('not_found', 'File not found.')
// Windows canonical paths may still differ in case between a symlink target and a joined path.
const fold = (path: string) => (process.platform === 'win32' ? path.toLowerCase() : path)
function inside(root: string, path: string) {
  const base = fold(root)
  const target = fold(path)
  return target === base || target.startsWith(base.endsWith(sep) ? base : base + sep)
}

export function saveImages(store: SessionStore, inputs: ImageInput[] = []): QueuedEntry['images'] {
  if (!inputs.length) return []
  const root = join(realpathSync(store.dir), 'attachments')
  if (realpathSync(root) !== root) throw forbidden()
  const uploads = new Map<string, Buffer>()
  const refs = inputs.map((input) => {
    const { mediaType } = input
    if ('path' in input) {
      const path = join(store.dir, input.path)
      const stats = lstatSync(path, { throwIfNoEntry: false })
      if (
        !stats?.isFile() ||
        realpathSync(path) !== join(root, basename(path)) ||
        !stats.size ||
        stats.size > MAX_IMAGE ||
        images.get(extname(path)) !== mediaType
      )
        throw new ApiError('bad_request', 'Invalid attachment reference.')
      return input
    }
    const bytes = Buffer.from(input.dataBase64, 'base64')
    if (!bytes.length || bytes.length > MAX_IMAGE) throw new ApiError('bad_request', 'Invalid attachment size.')
    const name = `${randomUUID()}.${mediaType.slice('image/'.length)}`
    uploads.set(name, bytes)
    return { path: `attachments/${name}`, mediaType }
  })
  for (const [name, bytes] of uploads) writeFileSync(join(root, name), bytes, { flag: 'wx', mode: 0o600 })
  return refs
}

export async function preview(store: SessionStore, raw: string) {
  const output = /^outputs\/[\w.-]+\.txt$/.test(raw) && (await Bun.file(join(store.dir, raw)).exists())
  const attachment = attachmentPath.safeParse(raw).success
  const root = output || attachment ? store.dir : store.meta.cwd
  const path = await realpath(resolve(root, raw)).catch(() => null)
  if (!path) throw missing()
  const home = await realpath(store.home)
  if (attachment && fold(path) !== fold(join(home, 'sessions', store.meta.id, raw))) throw forbidden()
  if (inside(home, path)) {
    if (
      !inside(join(home, 'sessions', store.meta.id), path) &&
      !inside(join(home, 'screenshots'), path) &&
      !(store.meta.bot && inside(store.meta.cwd, path))
    )
      throw forbidden()
  } else {
    // POSIX previews have always allowed /tmp; Windows uses its per-user temp directory.
    const temp = await realpath(process.platform === 'win32' ? tmpdir() : '/tmp').catch(() => null)
    if (!inside(store.meta.cwd, path) && !(temp && inside(temp, path))) throw forbidden()
  }
  const image = images.get(extname(path).toLowerCase())
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(() => null)
  if (!file) throw missing()
  try {
    const info = await file.stat()
    if (!info.isFile()) throw missing()
    const limit = image ? MAX_IMAGE : 2 * 1024 * 1024
    if (info.size > limit) throw new ApiError('bad_request', 'File exceeds the preview limit.', 413)
    const bytes = Buffer.alloc(info.size)
    const { bytesRead } = await file.read(bytes)
    return new Response(bytes.subarray(0, bytesRead), {
      headers: {
        'content-type': image ?? 'text/plain; charset=utf-8',
        'x-content-type-options': 'nosniff',
        'cache-control': 'no-store',
      },
    })
  } finally {
    await file.close()
  }
}
