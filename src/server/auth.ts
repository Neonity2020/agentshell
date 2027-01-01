import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import { error } from './http'

/** Paths that answer without a bearer token. Keep this list short on purpose. */
export const UNAUTHENTICATED_PATHS = new Set(['/api/ping'])

export function createRedactor(...apiKeyEnvs: string[]) {
  return createRedactorWithValues(apiKeyEnvs.map((key) => process.env[key] ?? ''))
}

export function createRedactorWithValues(values: string[]) {
  const keys = [
    'AGENTSHELL_TOKEN',
    'DEEPSEEK_API_KEY',
    'OPENAI_API_KEY',
    'ANTHROPIC_API_KEY',
    'ANTHROPIC_AUTH_TOKEN',
    'TAVILY_API_KEY',
    'EXA_API_KEY',
    'MAGPIE_API_KEY',
  ]
  // A shorter credential may be a prefix of a longer one.
  const secrets = keys
    .map((key) => process.env[key] ?? '')
    .concat(values)
    .filter(Boolean)
    .sort((a, b) => b.length - a.length)
  return (text: string) => {
    let safe = text.replace(/([?&](?:token|ticket|api[_-]?key)=)[^&#\s"]+/gi, '$1[redacted]')
    safe = safe.replace(/[\w-]{43}\.\d{13}(?!\d)/g, '[redacted]')
    for (const secret of secrets) safe = safe.replaceAll(secret, '[redacted]')
    return safe
  }
}

export interface AuthOptions {
  token: string
  /** Origins allowed on state-changing requests besides the server's own, e.g. the Vite dev server's. */
  extraOrigins: string[]
}

function safeEqual(a: string, b: string): boolean {
  // Hash first so both buffers have the same length: timingSafeEqual returns early on a length mismatch.
  const ha = createHash('sha256').update(a).digest()
  const hb = createHash('sha256').update(b).digest()
  return timingSafeEqual(ha, hb)
}

export function createAuth(opts: AuthOptions) {
  // Built for the bound port. Until setPort() has run nothing matches, so every request is refused (fail closed).
  let hosts = new Set<string>()
  let origins = new Set<string>()

  const sign = (scope: string, expiresAt: number) =>
    `${createHmac('sha256', opts.token).update(`${scope}|${expiresAt}`).digest('base64url')}.${expiresAt}`
  return {
    issue(scope: string) {
      const expiresAt = Date.now() + 300_000
      return { ticket: sign(scope, expiresAt), expiresAt }
    },

    verify(scope: string, ticket: string) {
      const expiresAt = Number(ticket.split('.')[1])
      return Number.isSafeInteger(expiresAt) && expiresAt > Date.now() && safeEqual(ticket, sign(scope, expiresAt))
    },

    setPort(port: number): void {
      hosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`])
      origins = new Set([
        `http://127.0.0.1:${port}`,
        `http://localhost:${port}`,
        `http://[::1]:${port}`,
        ...opts.extraOrigins,
      ])
    },

    /** Anti DNS-rebinding: the name in the Host header must be this server's own loopback address. */
    checkHost(req: Request): Response | null {
      const host = req.headers.get('host')
      if (host !== null && hosts.has(host)) return null
      return error('forbidden', 'Host header is not this server')
    },

    /** Cross-site state changes are refused. A request without an Origin (curl, scripts) is covered by the token. */
    checkOrigin(req: Request): Response | null {
      if (req.method === 'GET' || req.method === 'HEAD') return null
      const origin = req.headers.get('origin')
      if (origin === null || origins.has(origin)) return null
      return error('forbidden', 'Origin is not allowed')
    },

    checkToken(req: Request): Response | null {
      const header = req.headers.get('authorization')
      if (header === null || !header.startsWith('Bearer ')) {
        return error('unauthorized', 'Missing bearer token')
      }
      if (!safeEqual(header.slice('Bearer '.length), opts.token)) {
        return error('unauthorized', 'Invalid bearer token')
      }
      return null
    },
  }
}
