import { z } from 'zod'

/** The one line on stdout that launchers wait for (Spec §4.2). Everything else for humans goes to stderr. */
export interface ReadyInfo {
  origin: string
  token: string
  port: number
  pid: number
  version: string
}

export const loopbackHost = z.enum(['127.0.0.1', '::1', 'localhost'])
export const serverToken = z.string().min(16)
export const serverIdentity = z.object({
  port: z.int().min(1).max(65535),
  pid: z.int().positive(),
  version: z.string().min(1),
})
const readySchema = serverIdentity.extend({ url: z.url({ protocol: /^http$/ }) }).refine(({ url, port }) => {
  const parsed = URL.parse(url)
  return (
    parsed !== null &&
    loopbackHost.safeParse(parsed.hostname === '[::1]' ? '::1' : parsed.hostname).success &&
    Number(parsed.port || 80) === port &&
    !parsed.username &&
    !parsed.password &&
    parsed.pathname === '/' &&
    !parsed.hash &&
    parsed.searchParams.size === 1 &&
    serverToken.safeParse(parsed.searchParams.get('token')).success
  )
})
export type ReadyPayload = z.infer<typeof readySchema>

export const READY_PREFIX = 'AGENTSHELL_READY '

export function serverOrigin(host: string, port: number) {
  return `http://${host === '::1' ? '[::1]' : host}:${port}`
}

export function formatReady(info: ReadyInfo): string {
  const payload = JSON.stringify({
    url: `${info.origin}/?token=${encodeURIComponent(info.token)}`,
    port: info.port,
    pid: info.pid,
    version: info.version,
  })
  return `${READY_PREFIX}${payload}`
}

/** The payload of a READY line, or null when the line is anything else (a launcher reads lines it cannot predict). */
export function parseReady(line: string): ReadyPayload | null {
  if (!line.startsWith(READY_PREFIX)) return null
  try {
    return readySchema.parse(JSON.parse(line.slice(READY_PREFIX.length)))
  } catch {
    return null
  }
}
