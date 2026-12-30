import { createAuth, UNAUTHENTICATED_PATHS } from './auth'
import { error } from './http'
import { createRouter } from './router'
import { registerRoutes } from './routes'
import { createStaticHandler } from './static'

export interface AppOptions {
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
  registerRoutes(router, { version: opts.version })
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
        if (!UNAUTHENTICATED_PATHS.has(url.pathname)) {
          const unauthorized = auth.checkToken(req)
          if (unauthorized) return unauthorized
        }
        const route = router.match(req.method, url.pathname)
        if (route === null) return error('not_found', `No route for ${req.method} ${url.pathname}`)
        return await route.handler(req, route.params)
      }
      return serveStatic === null ? error('not_found', 'Not found') : serveStatic(url.pathname)
    } catch (err) {
      // The path alone is logged: headers carry the token, bodies carry whatever the caller sent.
      console.error(`[agentshell] unhandled error on ${req.method} ${new URL(req.url).pathname}:`, err)
      return error('internal', 'Internal error')
    }
  }

  return { fetch, setPort: auth.setPort }
}

export type App = ReturnType<typeof createApp>
