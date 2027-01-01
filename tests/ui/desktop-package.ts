import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron } from 'playwright'
import pkg from '../../package.json'
import { readPrivateJson } from '../../src/server/fs'
import { serverIdentity, serverToken } from '../../src/server/ready'
import { pingSchema, sessionListSchema, sessionOpenSchema } from '../../src/shared/protocol'

const isMac = process.platform === 'darwin'
const target = process.argv[2] ?? process.platform
if (target !== process.platform || (!isMac && process.platform !== 'win32'))
  throw new Error('Run smoke:desktop:mac on macOS or smoke:desktop:win on Windows.')

const name = isMac ? `AgentShell-${pkg.version}-mac-${process.arch}` : 'AgentShell-win32-x64'
const appDir = realpathSync.native(
  process.env.AGENTSHELL_PACKAGE_DIR ?? resolve(import.meta.dir, '../../release', name),
)
const contents = isMac ? join(appDir, 'AgentShell.app', 'Contents') : appDir
const resources = join(contents, isMac ? 'Resources' : 'resources')
const exe = join(contents, isMac ? 'MacOS/AgentShell' : 'AgentShell.exe')
const runtime = isMac ? 'runtime/bun' : 'runtime/bun.exe'
for (const resource of [
  'app/main.js',
  'app/preload.cjs',
  'app/icon.png',
  isMac ? 'icon.icns' : 'app/icon.ico',
  'server/main.js',
  'server/install.js',
  runtime,
  'web/index.html',
]) {
  assert(existsSync(join(resources, resource)), `Missing packaged resource: ${resource}`)
}
assert(!existsSync(join(resources, 'default_app.asar')))
if (isMac) {
  execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', join(appDir, 'AgentShell.app')])
  execFileSync('/usr/bin/codesign', ['--verify', '--strict', join(resources, runtime)])
}

const temp = realpathSync(mkdtempSync(join(tmpdir(), 'agentshell-package-')))
const home = join(temp, 'home')
const userData = join(temp, 'userData')
mkdirSync(home)
mkdirSync(userData)
writeFileSync(join(userData, 'desktop-state.json'), JSON.stringify({ locale: 'en' }), { mode: 0o600 })
const record = join(home, 'server.json')
const serverFile = serverIdentity.extend({ token: serverToken })
const server = () => serverFile.parse(readPrivateJson(record))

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
      HOME: temp,
      USERPROFILE: temp,
      ...(isMac ? { PATH: '/usr/bin:/bin:/usr/sbin:/sbin' } : {}),
      AGENTSHELL_HOME: home,
      AGENTSHELL_PORT: '0',
      AGENTSHELL_HOST: '127.0.0.1',
      AGENTSHELL_BUN: join(temp, 'missing-bun'),
      AGENTSHELL_STATIC_DIR: '-',
      AGENTSHELL_DISABLE_UPDATES: '1',
      DEEPSEEK_API_KEY: crypto.randomUUID(),
    },
    // A cold Rosetta launch may translate both Electron and the bundled Bun before Playwright attaches.
    timeout: isMac ? 120_000 : 30_000,
  })

async function quit(desktop: Awaited<ReturnType<typeof launch>>, label: string) {
  const child = desktop.process()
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
  await waitFor(() => child.exitCode !== null, 10_000)
  assert.equal(child.exitCode, 0)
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
let serverPid: number | undefined
try {
  desktop = await launch()
  const page = await desktop.firstWindow({ timeout: 30_000 })
  page.setDefaultTimeout(15_000)
  await page.getByText('Connected', { exact: true }).waitFor()
  assert.equal(await page.evaluate(() => window.agentShell?.platform), process.platform)
  assert.equal(await page.locator('html').getAttribute('lang'), 'en')
  assert.equal(await page.getByRole('button', { name: /Update to/ }).count(), 0)
  assert(!page.url().includes('token'))
  assert.equal(await desktop.evaluate(({ app }) => app.isPackaged), true)
  const updateProbe = await desktop.evaluate(async ({ Menu }) => {
    const original = globalThis.fetch
    let online = 0
    Object.assign(globalThis, {
      fetch: (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input).startsWith('https://api.github.com/')) {
          online++
          return Promise.reject(new Error('Online update source is disabled in smoke tests.'))
        }
        return original(input, init)
      },
    })
    let clicked = false
    for (const top of Menu.getApplicationMenu()?.items ?? []) {
      for (const item of top.submenu?.items ?? []) {
        if (item.label === 'Check for Updates…') {
          item.click()
          clicked = true
        }
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 250))
    Object.assign(globalThis, { fetch: original })
    return { clicked, online }
  })
  assert.deepEqual(updateProbe, { clicked: true, online: 0 })

  assert.equal(await desktop.evaluate(({ app }) => app.getVersion()), pkg.version)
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
  const headers = { authorization: `Bearer ${first.token}` }
  const listed = await fetch(`${origin}/api/sessions?limit=50`, { headers })
  assert.equal(listed.status, 200)
  sessionListSchema.parse(await listed.json())

  // Drive a real turn through the packaged UI against the loopback model endpoint.
  const message = page.getByRole('textbox', { name: 'Message' })
  await message.fill('Run the packaged check')
  await message.press('Enter')
  await page.waitForURL('**/s/*')
  await page.getByText('Packaged check complete.').waitFor({ timeout: 30_000 })
  await page.getByRole('button', { name: 'Send', exact: true }).waitFor()
  assert.equal(modelCalls, 2)
  assert.equal(sawToolResult, true)
  const sessions = sessionListSchema.parse(await (await fetch(`${origin}/api/sessions?limit=50`, { headers })).json())
  const sessionId = sessions.sessions[0]?.id
  assert(sessionId)
  const open = sessionOpenSchema.parse(await (await fetch(`${origin}/api/sessions/${sessionId}`, { headers })).json())
  assert.equal(open.history.find((event) => event.type === 'turn_end')?.status, 'done')
  assert(open.history.find((event) => event.type === 'tool_end')?.output.includes('packaged-shell-ok'))

  // Check the actual daemon, since a local development runtime could otherwise mask a broken package.
  const command = isMac
    ? execFileSync('/bin/ps', ['-ww', '-p', String(first.pid), '-o', 'command='], { encoding: 'utf8' })
    : execFileSync(
        join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
        [
          '-NoProfile',
          '-Command',
          '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new(); ' +
            `(Get-CimInstance Win32_Process -Filter "ProcessId=${first.pid}").CommandLine`,
        ],
        { encoding: 'utf8', windowsHide: true },
      )
  for (const file of [runtime, 'server/main.js']) {
    assert(command.toLowerCase().includes(join(resources, file).toLowerCase()), `Daemon did not use packaged ${file}`)
  }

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
  await quit(desktop, 'Quit AgentShell')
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
  await second.getByRole('button', { name: 'Default, 1 session', expanded: false }).click()
  await second.locator(`a[href="/s/${sessionId}"]`).click()
  await second.getByText('Packaged check complete.').waitFor()
  const followUp = second.getByRole('textbox', { name: 'Message' })
  await followUp.fill('Continue after reopening')
  await followUp.press('Enter')
  await second.getByText('Packaged check complete.').nth(1).waitFor()
  await second.getByRole('button', { name: 'Send', exact: true }).waitFor()
  assert.equal(modelCalls, 3)
  await quit(desktop, 'Quit AgentShell Completely')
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
  if (serverPid === undefined && existsSync(record)) serverPid = server().pid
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
