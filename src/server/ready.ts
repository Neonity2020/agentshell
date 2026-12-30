/** The one line on stdout that launchers wait for (Spec §4.2). Everything else for humans goes to stderr. */
export interface ReadyInfo {
  origin: string
  token: string
  port: number
  pid: number
  version: string
}

export interface ReadyPayload {
  url: string
  port: number
  pid: number
  version: string
}

export const READY_PREFIX = 'AGENTSHELL_READY '

export function formatReady(info: ReadyInfo): string {
  const payload = JSON.stringify({
    url: `${info.origin}/?token=${info.token}`,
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
    return JSON.parse(line.slice(READY_PREFIX.length)) as ReadyPayload
  } catch {
    return null
  }
}
