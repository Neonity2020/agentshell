import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { createApp } from './app'
import { loadConfig } from './config'
import { launchBackground, watchIdle, watchSuperseded } from './daemon'
import { writeFileAtomic } from './fs'
import { formatReady, serverOrigin } from './ready'

const config = loadConfig()
await mkdir(config.home, { recursive: true, mode: 0o700 })

// Only the detached child has the private startup channel.
if (config.background && !process.send) {
  try {
    console.log(await launchBackground(config))
  } catch {
    console.error('[agentshell] Could not start the background server. Check the port and configuration.')
    process.exit(1)
  }
  process.exit(0)
}

const app = createApp(config)
let server: ReturnType<typeof Bun.serve>
let activity: (() => void) | undefined
try {
  server = Bun.serve({
    hostname: config.host,
    port: config.port,
    idleTimeout: 60,
    fetch(req) {
      activity?.()
      return app.fetch(req)
    },
  })
} catch (err) {
  // A taken port is the common case (another instance, a stale daemon): say so instead of a stack trace.
  console.error(`[agentshell] could not listen on ${config.host}:${config.port}:`, err)
  process.exit(1)
}
// The types allow an absent port (it is only optional for publish/subscribe); listening without one is impossible.
const port = server.port
if (port === undefined) throw new Error('Bun.serve returned no port')
// The Host and Origin checks need the port that was actually bound (0 means "any free port").
app.setPort(port)

const origin = serverOrigin(config.host, port)
const info = { port, token: config.token, pid: process.pid, version: config.version }

await writeFileAtomic(
  join(config.home, 'server.json'),
  JSON.stringify({
    ...info,
    host: config.host === '127.0.0.1' ? undefined : config.host,
    startedAt: Date.now(),
  }),
)

let closing = false
async function shutdown() {
  if (closing) return
  closing = true
  void server.stop(true)
  await app.close()
  process.exit(0)
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)

const line = formatReady({ ...info, origin })
if (config.background) {
  activity = watchIdle(() => server.pendingRequests > 0 || app.busy(), shutdown)
  // An old window's connections must not pin a superseded version; only a running turn delays retirement.
  watchSuperseded(config.home, config.version, process.pid, () => app.busy(), shutdown)
  process.send?.(line)
} else {
  console.log(line)
  console.error(`[agentshell] listening on ${origin} (pid ${process.pid}, home ${config.home})`)
}
