import { resolve } from 'node:path'
import { z } from 'zod'
import type { Provider } from '../agent/types'
import { createAuth, UNAUTHENTICATED_PATHS } from './auth'
import { ApiError, error } from './http'
import { Hub } from './hub'
import { createRouter } from './router'
import { registerRoutes } from './routes'
import { createStaticHandler } from './static'

export interface AppOptions {
  home: string
  provider?: Provider
  token: string
  version: string
  extraOrigins: string[]
  staticDir: string | null
}

/**
 * The whole HTTP surface of the server as one fetch handler, so the same code runs under Bun.serve in production
 * and directly against crafted Requests in tests.
 */
export function createApp(opts: AppOptions) {
  const auth = createAuth({ token: opts.token, extraOrigins: opts.extraOrigins })
  const router = createRouter()
  const hub = new Hub(resolve(opts.home), opts.token, opts.provider)
  registerRoutes(router, { version: opts.version, hub, auth })
  const serveStatic = opts.staticDir === null ? null : createStaticHandler(opts.staticDir)

  async function fetch(req: Request): Promise<Response> {
    try {
      // Host comes first: a rebinding attack never gets to learn anything else about this server.
      const denied = auth.checkHost(req)
      if (denied) return denied
      const url = new URL(req.url)
      if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
        const refused = auth.checkOrigin(req)
        if (refused) return refused
        if (req.method !== 'GET' || !UNAUTHENTICATED_PATHS.has(url.pathname)) {
          const unauthorized = auth.checkToken(req)
          if (unauthorized) {
            const id = req.method === 'GET' && /^\/api\/sessions\/([0-9a-f-]+)\/file$/.exec(url.pathname)?.[1]
            const ticket = url.searchParams.get('ticket')
            const path = url.searchParams.get('path')
            if (!id || !ticket || !path || !auth.verify(`session:${id}:file:${path}`, ticket)) return unauthorized
          }
        }
        const route = router.match(req.method, url.pathname)
        if (route === null) return error('not_found', 'No matching route.')
        return await route.handler(req, route.params)
      }
      return serveStatic === null ? error('not_found', 'Not found') : serveStatic(url.pathname)
    } catch (err) {
      if (err instanceof ApiError) return error(err.code, err.message, err.status)
      if (err instanceof z.ZodError || err instanceof URIError)
        return error('bad_request', 'Invalid request parameters.')
      console.error('[agentshell] Unhandled request error.')
      return error('internal', 'Internal error')
    }
  }

  return { fetch, setPort: auth.setPort, busy: () => hub.busy, close: () => hub.close() }
}

export type App = ReturnType<typeof createApp>
