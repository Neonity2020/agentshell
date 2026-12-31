import { resolve } from 'node:path'
import { killProcessTree } from '../src/agent/shell'
import { parseReady, READY_PREFIX } from '../src/server/ready'

/**
 * `bun run dev`: the Bun API server and the Vite dev server as two separate processes, so a Vite restart (config
 * change, HMR) never touches the agent process. The API's READY line is turned into the URL to open in a browser.
 *
 *   AGENTSHELL_DEV_PORT  port of the API server (default 7317; Vite proxies /api to it)
 *   AGENTSHELL_WEB_PORT  port of the Vite dev server (default 5173)
 */
const apiPort = Number(process.env.AGENTSHELL_DEV_PORT ?? 7317)
const webPort = Number(process.env.AGENTSHELL_WEB_PORT ?? 5173)
if (!Number.isInteger(apiPort) || !Number.isInteger(webPort)) {
  console.error('[dev] AGENTSHELL_DEV_PORT and AGENTSHELL_WEB_PORT must be integers')
  process.exit(1)
}

const root = resolve(import.meta.dir, '..')
const webOrigins = [`http://localhost:${webPort}`, `http://127.0.0.1:${webPort}`].join(',')

// Each child leads its own process group, so a stop reaches what Vite or the server may have started itself.
const api = Bun.spawn([process.execPath, 'run', 'src/server/main.ts'], {
  cwd: root,
  env: { ...process.env, AGENTSHELL_PORT: String(apiPort), AGENTSHELL_EXTRA_ORIGINS: webOrigins },
  detached: true,
  stdout: 'pipe',
  stderr: 'inherit',
})
const web = Bun.spawn([process.execPath, 'x', 'vite', 'dev', '--port', String(webPort), '--strictPort'], {
  cwd: root,
  env: { ...process.env, AGENTSHELL_DEV_PORT: String(apiPort), AGENTSHELL_WEB_PORT: String(webPort) },
  detached: true,
  stdout: 'inherit',
  stderr: 'inherit',
})

let stopping = false
function stop(code: number): void {
  if (stopping) return
  stopping = true
  for (const child of [api, web]) {
    if (child.pid === undefined) continue
    if (process.platform === 'win32') {
      killProcessTree(child.pid)
      continue
    }
    try {
      process.kill(-child.pid, 'SIGTERM')
    } catch {
      // Already gone.
    }
  }
  process.exit(code)
}
process.on('SIGINT', () => stop(0))
process.on('SIGTERM', () => stop(0))
// Whichever child exits first ends the session: a dev setup with half of it alive is a confusing failure.
api.exited.then((code) => stop(code ?? 1))
web.exited.then((code) => stop(code ?? 1))

// The API's stdout is the READY line (and nothing else, by contract); it is echoed and parsed, never buffered whole.
const reader = api.stdout.pipeThrough(new TextDecoderStream()).getReader()
let buffer = ''
let announced = false
for (;;) {
  const { value, done } = await reader.read()
  if (done) break
  buffer += value
  for (let newline = buffer.indexOf('\n'); newline !== -1; newline = buffer.indexOf('\n')) {
    const line = buffer.slice(0, newline)
    buffer = buffer.slice(newline + 1)
    process.stdout.write(`${line}\n`)
    if (!announced && line.startsWith(READY_PREFIX)) {
      announced = true
      // The token travels inside the API's URL; the browser needs the same token on the Vite origin.
      const ready = parseReady(line)
      if (!ready) {
        console.error('[dev] Invalid server announcement.')
        stop(1)
        break
      }
      const query = new URL(ready.url).search
      process.stdout.write(
        `\n  ➜ Web UI   http://localhost:${webPort}/${query}\n  ➜ API      http://127.0.0.1:${apiPort}\n\n`,
      )
    }
  }
}
stop(0)
