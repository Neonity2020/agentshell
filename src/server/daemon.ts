import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { z } from 'zod'
import { pingSchema } from '../shared/protocol'
import type { ServerConfig } from './config'
import { acquireLock, readPrivateJson, releaseLock } from './fs'
import { ApiError } from './http'
import { formatReady, loopbackHost, parseReady, serverIdentity, serverOrigin, serverToken } from './ready'

const serverFile = serverIdentity.extend({
  host: loopbackHost.default('127.0.0.1'),
  token: serverToken,
  startedAt: z.int().nonnegative(),
})

async function aliveServer(info: z.infer<typeof serverFile>) {
  try {
    process.kill(info.pid, 0)
  } catch {
    return false
  }
  // A recycled PID alone does not identify a server. Never send credentials to a stale port.
  try {
    const origin = serverOrigin(info.host, info.port)
    const ping = await fetch(`${origin}/api/ping`, { redirect: 'error', signal: AbortSignal.timeout(1500) })
    return ping.ok && pingSchema.parse(await ping.json()).version === info.version
  } catch {
    return false
  }
}

async function existingServer({ home, version, staticDir }: ServerConfig) {
  try {
    const info = serverFile.parse(readPrivateJson(join(home, 'server.json')))
    if (info.version !== version) return
    if (!(await aliveServer(info))) return
    const origin = serverOrigin(info.host, info.port)
    // An API-only instance also passes ping, but cannot open the desktop window.
    if (staticDir && existsSync(join(staticDir, 'index.html'))) {
      const page = await fetch(origin, { method: 'HEAD', redirect: 'error', signal: AbortSignal.timeout(1500) })
      if (page.status !== 200 || !page.headers.get('content-type')?.startsWith('text/html')) return
    }
    return formatReady({ ...info, origin })
  } catch {
    // A missing, stale or unusable record is replaced only after a successful bind.
    return
  }
}

async function spawnServer(entry: string) {
  const ready = Promise.withResolvers<string | null>()
  const child = Bun.spawn([process.execPath, entry, ...process.argv.slice(2)], {
    detached: true,
    windowsHide: true,
    stdio: ['ignore', 'ignore', 'ignore'],
    ipc(line: unknown) {
      ready.resolve(typeof line === 'string' && parseReady(line)?.pid === child.pid ? line : null)
    },
    onExit: () => ready.resolve(null),
  })
  const timeout = setTimeout(() => ready.resolve(null), 15_000)
  const line = await ready.promise
  clearTimeout(timeout)
  if (!line) {
    child.kill()
    await child.exited
    throw new Error('Background server did not become ready.')
  }
  child.disconnect()
  child.unref()
  return line
}

export async function launchBackground(
  config: ServerConfig,
  // argv[1] is the running entry file (source main.ts in development, bundled main.js in the desktop package).
  entry = resolve(process.argv[1] ?? join(import.meta.dir, 'main.ts')),
) {
  const path = join(config.home, 'startup.lock')
  const deadline = Date.now() + 20_000
  for (;;) {
    let lock: string
    try {
      lock = acquireLock(path)
    } catch (error) {
      if (!(error instanceof ApiError && error.code === 'session_busy') || Date.now() >= deadline) throw error
      await Bun.sleep(50)
      continue
    }
    try {
      return (await existingServer(config)) ?? (await spawnServer(entry))
    } finally {
      releaseLock(path, lock)
    }
  }
}

export const SUPERSEDED_POLL_MS = 1000

/**
 * An upgraded launcher publishes its own server.json instead of terminating the old process (Spec §4.2).
 * The old version keeps its session locks until it retires here, so do it as soon as no turn would be cut off.
 */
export function watchSuperseded(
  home: string,
  version: string,
  pid: number,
  active: () => boolean,
  shutdown: () => void,
  interval = SUPERSEDED_POLL_MS,
) {
  let checking = false
  const timer = setInterval(() => {
    if (checking || active()) return
    let info: z.infer<typeof serverFile>
    try {
      info = serverFile.parse(readPrivateJson(join(home, 'server.json')))
    } catch {
      return
    }
    // A same-version twin is the documented API-only setup, not an upgrade taking over the home.
    if (info.pid === pid || info.version === version) return
    checking = true
    void aliveServer(info)
      .then((alive) => {
        if (!alive) return
        clearInterval(timer)
        shutdown()
      })
      .finally(() => {
        checking = false
      })
  }, interval)
  return () => clearInterval(timer)
}

export const IDLE_MS = 30 * 60_000

export function watchIdle(
  active: () => boolean,
  shutdown: () => void,
  timeout = IDLE_MS,
  // Injectable so the idle window can be driven by a test clock instead of waiting out the timeout.
  clock = () => performance.now(),
) {
  let since: number | undefined = clock()
  const timer = setInterval(
    () => {
      if (active()) {
        since = undefined
        return
      }
      const now = clock()
      since ??= now
      if (now - since >= timeout) {
        clearInterval(timer)
        shutdown()
      }
    },
    Math.min(1000, timeout),
  )
  return () => {
    since = clock()
  }
}
