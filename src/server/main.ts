import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { createApp } from './app'
import { loadConfig } from './config'
import { writeFileAtomic } from './fs'
import { formatReady } from './ready'

const config = loadConfig()
await mkdir(config.home, { recursive: true, mode: 0o700 })

const app = createApp(config)
let server: ReturnType<typeof Bun.serve>
try {
  server = Bun.serve({ hostname: config.host, port: config.port, idleTimeout: 60, fetch: app.fetch })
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

const host = config.host.includes(':') ? `[${config.host}]` : config.host
const origin = `http://${host}:${port}`

await writeFileAtomic(
  join(config.home, 'server.json'),
  JSON.stringify({
    port,
    token: config.token,
    pid: process.pid,
    version: config.version,
    startedAt: Date.now(),
  }),
)

// stdout is for programs (the dev launcher, the desktop shell, tests); people read stderr.
console.log(formatReady({ origin, token: config.token, port, pid: process.pid, version: config.version }))
console.error(`[agentshell] listening on ${origin} (pid ${process.pid}, home ${config.home})`)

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
