import { extname, resolve, sep } from 'node:path'
import { error } from './http'

const BASE_HEADERS = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
}

/** Serves the built SPA from a directory, with a fallback to index.html for client-side routes. */
export function createStaticHandler(root: string) {
  const base = resolve(root)
  const indexPath = resolve(base, 'index.html')
  const withCache = (file: ReturnType<typeof Bun.file>, cacheControl: string) =>
    new Response(file, { headers: { ...BASE_HEADERS, 'cache-control': cacheControl } })

  return async function serve(pathname: string): Promise<Response> {
    let decoded: string
    try {
      decoded = decodeURIComponent(pathname)
    } catch {
      return error('bad_request', 'Malformed path')
    }
    if (decoded.includes('\0')) return error('bad_request', 'Malformed path')
    const target = resolve(base, `.${decoded === '/' ? '/index.html' : decoded}`)
    // The prefix check on the resolved path is what stops `..` segments and encoded variants from leaving the root.
    if (target !== base && !target.startsWith(base + sep)) {
      return error('forbidden', 'Path escapes the web root')
    }
    // The entry page references hashed asset names, so it must never be a stale copy: not stored at all, whichever
    // way it is reached (/, /index.html, or the fallback for a client route such as /s/<id>).
    if (target === indexPath) {
      const index = Bun.file(indexPath)
      if (!(await index.exists())) {
        return error('internal', 'The web UI has not been built; run `bun run build` or use `bun run dev`')
      }
      return withCache(index, 'no-store')
    }
    const file = Bun.file(target)
    if (await file.exists()) {
      // Vite emits content-hashed filenames under /assets/: those can be cached forever, nothing else can.
      return withCache(file, pathname.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache')
    }
    // A path without an extension is a client route (/s/<id>, /settings): the browser router resolves it.
    if (extname(target) === '') {
      const index = Bun.file(indexPath)
      if (await index.exists()) return withCache(index, 'no-store')
      return error('internal', 'The web UI has not been built; run `bun run build` or use `bun run dev`')
    }
    return error('not_found', 'Not found')
  }
}
