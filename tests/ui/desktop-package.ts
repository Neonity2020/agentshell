import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron } from 'playwright'
import pkg from '../../package.json'
import { serverIdentity } from '../../src/server/ready'
import { pingSchema, sessionListSchema } from '../../src/shared/protocol'

/**
 * Smoke test for the self-contained Windows build produced by `bun run package:win`:
 *   bun run smoke:desktop:win
 * It boots AgentShell.exe with an isolated home and user-data directory, never the real ~/.agentshell.
 */
if (process.platform !== 'win32') throw new Error('smoke:desktop:win runs only on Windows.')

const root = resolve(import.meta.dir, '../..')
const appDir = process.env.AGENTSHELL_PACKAGE_DIR
  ? resolve(process.env.AGENTSHELL_PACKAGE_DIR)
  : join(root, 'release', 'AgentShell-win32-x64')
const exe = join(appDir, 'AgentShell.exe')
for (const resource of [
  'resources/app/main.js',
  'resources/app/preload.cjs',
  'resources/app/icon.ico',
  'resources/server/main.js',
  'resources/runtime/bun.exe',
  'resources/web/index.html',
]) {
  assert(existsSync(join(appDir, resource)), `Missing packaged resource: ${resource}`)
}

const temp = realpathSync(mkdtempSync(join(tmpdir(), 'agentshell-package-')))
const home = join(temp, 'home')
const userData = join(temp, 'userData')
mkdirSync(home)
mkdirSync(userData)
writeFileSync(join(userData, 'desktop-state.json'), JSON.stringify({ locale: 'en' }), { mode: 0o600 })
const record = join(home, 'server.json')
const server = () => serverIdentity.parse(JSON.parse(readFileSync(record, 'utf8')))

// A loopback Anthropic-compatible stream proves the bundled server, provider SDK, tools and shell work together.
const messageStart = {
  type: 'message_start',
  message: {
    id: 'msg1',
    role: 'assistant',
    type: 'message',
    content: [],
    model: 'deepseek-flash',
    usage: { input_tokens: 10, output_tokens: 0 },
  },
}
const toolTurn = [
  messageStart,
  { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'call_1', name: 'bash', input: {} } },
  {
    type: 'content_block_delta',
    index: 0,
    delta: {
      type: 'input_json_delta',
      partial_json: JSON.stringify({ command: 'echo packaged-shell-ok', description: 'Print packaged shell marker' }),
    },
  },
  { type: 'content_block_stop', index: 0 },
  { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 8 } },
  { type: 'message_stop' },
]
const answerTurn = [
  messageStart,
  { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Packaged check complete.' } },
  { type: 'content_block_stop', index: 0 },
  { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 4 } },
  { type: 'message_stop' },
]
const sse = (events: { type: string }[]) =>
  new Response(events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''), {
    headers: { 'content-type': 'text/event-stream' },
  })
let modelCalls = 0
let sawToolResult = false
const model = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  async fetch(req) {
    const body: unknown = await req.json()
    modelCalls++
    if (modelCalls === 1) return sse(toolTurn)
    sawToolResult = JSON.stringify(body).includes('packaged-shell-ok')
    return sse(answerTurn)
  },
})
writeFileSync(
  join(home, 'config.json'),
  JSON.stringify({
    approvalMode: 'auto',
    providers: { deepseek: { apiKeyEnv: 'DEEPSEEK_API_KEY', baseURL: `http://127.0.0.1:${model.port}/v1` } },
  }),
)

const launch = () =>
  _electron.launch({
    executablePath: exe,
    args: [`--user-data-dir=${userData}`],
    env: {
      ...process.env,
      AGENTSHELL_HOME: home,
      AGENTSHELL_STATIC_DIR: '-',
      DEEPSEEK_API_KEY: 'packaged-smoke-key',
    },
    timeout: 30_000,
  })

const exited = (desktop: Awaited<ReturnType<typeof launch>>) =>
  new Promise<void>((done) => {
    const child = desktop.process()
    if (child.exitCode !== null) done()
    else child.once('exit', () => done())
  })

async function clickMenu(desktop: Awaited<ReturnType<typeof launch>>, label: string) {
  await desktop.evaluate(({ Menu }, wanted) => {
    for (const top of Menu.getApplicationMenu()?.items ?? []) {
      const item = top.submenu?.items.find((entry) => entry.label === wanted)
      if (item) {
        item.click()
        return
      }
    }
    throw new Error(`Menu item not found: ${wanted}`)
  }, label)
}

function alive(pid: number) {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

async function waitFor(check: () => boolean, timeoutMs: number) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (check()) return
    await new Promise((done) => setTimeout(done, 100))
  }
  throw new Error('Timed out waiting for the packaged app.')
}

let desktop: Awaited<ReturnType<typeof launch>> | undefined
let serverPid = 0
try {
  desktop = await launch()
  const page = await desktop.firstWindow({ timeout: 30_000 })
  page.setDefaultTimeout(15_000)
  await page.getByText('Connected', { exact: true }).waitFor()
  assert.equal(await page.evaluate(() => window.agentShell?.platform), 'win32')
  assert.equal(await page.locator('html').getAttribute('lang'), 'en')
  assert(!page.url().includes('token'))
  assert.equal(await desktop.evaluate(({ app }) => app.isPackaged), true)

  const first = server()
  serverPid = first.pid
  assert.equal(first.version, pkg.version)
  const origin = `http://127.0.0.1:${first.port}`
  const rootPage = await fetch(`${origin}/`)
  assert.equal(rootPage.status, 200)
  assert.equal(rootPage.headers.get('cache-control'), 'no-store')
  assert((await rootPage.text()).includes('<div id="root">'))
  const fallback = await fetch(`${origin}/settings`)
  assert.equal(fallback.status, 200)
  assert.equal(fallback.headers.get('cache-control'), 'no-store')
  const ping = pingSchema.parse(await (await fetch(`${origin}/api/ping`)).json())
  assert.equal(ping.version, pkg.version)
  const { token } = JSON.parse(readFileSync(record, 'utf8'))
  const headers = { authorization: `Bearer ${token}` }
  const listed = await fetch(`${origin}/api/sessions?limit=50`, { headers })
  assert.equal(listed.status, 200)
  sessionListSchema.parse(await listed.json())

  // Drive a real turn through the packaged UI against the loopback model endpoint.
  const message = page.getByRole('textbox', { name: 'Message' })
  await message.fill('Run the packaged check')
  await message.press('Enter')
  await page.waitForURL('**/s/*')
  await page.getByText('Packaged check complete.').waitFor({ timeout: 30_000 })
  assert.equal(modelCalls, 2)
  assert.equal(sawToolResult, true)
  const sessions = sessionListSchema.parse(await (await fetch(`${origin}/api/sessions?limit=50`, { headers })).json())
  const sessionId = sessions.sessions[0]?.id
  assert(sessionId)
  const open = await (await fetch(`${origin}/api/sessions/${sessionId}`, { headers })).json()
  assert.equal(open.history.find((event: { type: string }) => event.type === 'turn_end')?.status, 'done')
  assert(
    open.history.find((event: { type: string }) => event.type === 'tool_end')?.output?.includes('packaged-shell-ok'),
  )

  // The daemon must be the bundled Bun running the bundled server, not a globally installed runtime or repo file.
  const ps = Bun.spawn(
    [
      join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      '-NoProfile',
      '-Command',
      `[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new(); (Get-CimInstance Win32_Process -Filter "ProcessId=${first.pid}").CommandLine`,
    ],
    { stdout: 'pipe', stderr: 'pipe', windowsHide: true },
  )
  const command = (await new Response(ps.stdout).text()).trim()
  assert.equal(await ps.exited, 0)
  assert(command.toLowerCase().includes(join(appDir, 'resources', 'runtime', 'bun.exe').toLowerCase()), command)
  assert(command.toLowerCase().includes(join(appDir, 'resources', 'server', 'main.js').toLowerCase()), command)

  // Closing the window hides it; the background server keeps running.
  const hidden = await desktop.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    if (!win) return false
    win.close()
    return !win.isDestroyed() && !win.isVisible()
  })
  assert.equal(hidden, true)
  assert.equal((await fetch(`${origin}/api/ping`)).status, 200)
  const rawState = readFileSync(join(userData, 'desktop-state.json'), 'utf8')
  assert.equal(JSON.parse(rawState).locale, 'en')
  assert(!rawState.includes('token'))

  // A normal quit closes the app but leaves the daemon for running work.
  await clickMenu(desktop, 'Quit AgentShell')
  await exited(desktop)
  desktop = undefined
  await new Promise((done) => setTimeout(done, 300))
  assert.equal(alive(first.pid), true)
  assert.equal((await fetch(`${origin}/api/ping`)).status, 200)

  // Relaunching reuses the same server; Quit Completely stops the process tree.
  desktop = await launch()
  const second = await desktop.firstWindow({ timeout: 30_000 })
  await second.getByText('Connected', { exact: true }).waitFor()
  assert.equal(server().pid, first.pid)
  assert.equal(server().port, first.port)
  await clickMenu(desktop, 'Quit AgentShell Completely')
  await exited(desktop)
  desktop = undefined
  await waitFor(() => !alive(first.pid), 10_000)
  serverPid = 0
  let reachable = true
  try {
    await fetch(`${origin}/api/ping`, { signal: AbortSignal.timeout(1000) })
  } catch {
    reachable = false
  }
  assert.equal(reachable, false)
  console.log('Packaged desktop smoke passed: bundled runtime, UI, turn, close-to-tray, reuse and Quit Completely.')
} finally {
  model.stop(true)
  if (desktop) await desktop.close().catch(() => {})
  if (serverPid && alive(serverPid)) {
    try {
      process.kill(serverPid, 'SIGKILL')
    } catch {
      // Already gone.
    }
  }
  await waitFor(() => {
    try {
      rmSync(temp, { recursive: true, force: true })
      return true
    } catch {
      return false
    }
  }, 10_000).catch(() => {})
}
