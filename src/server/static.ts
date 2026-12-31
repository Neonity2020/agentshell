import { readFileSync } from 'node:fs'
import { extname, resolve, sep } from 'node:path'
import { error } from './http'

declare const AGENTSHELL_WEB_FILES: string[]
const packagedFiles = typeof AGENTSHELL_WEB_FILES === 'undefined' ? undefined : AGENTSHELL_WEB_FILES

const BASE_HEADERS = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
}

/** Serves the built SPA from a directory, with a fallback to index.html for client-side routes. */
export function createStaticHandler(root: string, files = packagedFiles) {
  const base = resolve(root)
  const indexPath = resolve(base, 'index.html')
  // A packaged daemon can outlive the installation path, including pages it has never served.
  let assets: Map<string, Blob> | undefined
  if (files) {
    assets = new Map()
    for (const name of files) {
      const path = resolve(base, name)
      assets.set(path, new Blob([readFileSync(path)], { type: Bun.file(path).type }))
    }
  }
  const lookup = async (path: string) => {
    if (assets) return assets.get(path)
    const file = Bun.file(path)
    return (await file.exists()) ? file : undefined
  }
  const withCache = (file: Blob, cacheControl: string) =>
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
    if (target !== indexPath) {
      const file = await lookup(target)
      // Vite emits content-hashed filenames under /assets/: those can be cached forever, nothing else can.
      if (file)
        return withCache(file, pathname.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache')
      if (extname(target)) return error('not_found', 'Not found')
    }
    // The entry page references hashed assets and must be fresh even on client-side routes.
    const index = await lookup(indexPath)
    if (index) return withCache(index, 'no-store')
    return error('internal', 'The web UI has not been built; run `bun run build` or use `bun run dev`')
  }
}
