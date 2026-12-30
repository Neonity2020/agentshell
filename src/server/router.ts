export type RouteParams = Record<string, string>
export type RouteHandler = (req: Request, params: RouteParams) => Response | Promise<Response>

interface Route {
  method: string
  pattern: RegExp
  keys: string[]
  handler: RouteHandler
}

function escapeLiteral(segment: string): string {
  return segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** A small path router: literal segments plus `:name` parameters, matched exactly (no trailing slash). */
export function createRouter() {
  const routes: Route[] = []

  function add(method: string, path: string, handler: RouteHandler): void {
    const keys: string[] = []
    const source = path
      .split('/')
      .map((segment) => {
        if (segment.startsWith(':')) {
          keys.push(segment.slice(1))
          return '([^/]+)'
        }
        return escapeLiteral(segment)
      })
      .join('/')
    routes.push({ method, pattern: new RegExp(`^${source}$`), keys, handler })
  }

  function match(method: string, pathname: string): { handler: RouteHandler; params: RouteParams } | null {
    for (const route of routes) {
      if (route.method !== method) continue
      const found = route.pattern.exec(pathname)
      if (found === null) continue
      const params: RouteParams = {}
      route.keys.forEach((key, index) => {
        const value = found[index + 1]
        if (value !== undefined) params[key] = decodeURIComponent(value)
      })
      return { handler: route.handler, params }
    }
    return null
  }

  return { add, match }
}

export type Router = ReturnType<typeof createRouter>
