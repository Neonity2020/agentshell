import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { app, BrowserWindow, dialog, ipcMain, Notification, shell } from 'electron'
import { z } from 'zod'
import { parseReady } from '../src/server/ready.ts'
import { MAX_BODY, pingSchema, sessionIdSchema, sessionListSchema } from '../src/shared/protocol.ts'

const entry = join(import.meta.dirname, '../src/server/main.ts')
const preload = join(import.meta.dirname, 'preload.js')
const webPreferences = { nodeIntegration: false, contextIsolation: true, sandbox: true, partition: 'agentshell' }
// A replacement daemon can choose a different port, which changes the renderer's storage origin.
const drafts = new Map()
const draftId = z.union([z.literal('new'), sessionIdSchema])
const draftText = z.string().max(MAX_BODY)
let win
let server
let failures = 0

async function connect() {
  const { stdout } = await promisify(execFile)('bun', [entry, '--background'], { timeout: 40_000 })
  const ready = parseReady(stdout.trim())
  if (!ready) throw new Error('Invalid server announcement.')
  const url = new URL(ready.url)
  const previous = URL.parse(win.webContents.getURL())
  if (previous && previous.origin === server?.origin) url.pathname = previous.pathname
  server = { ...ready, origin: url.origin, token: url.searchParams.get('token') }
  await win.loadURL(url.href)
  failures = 0
}

async function checkHealth() {
  try {
    const ping = await fetch(`${server.origin}/api/ping`, { signal: AbortSignal.timeout(5000), redirect: 'error' })
    if (!ping.ok) throw new Error('Ping failed.')
    const { version } = pingSchema.parse(await ping.json())
    // Another instance can take the same port and version with a new token.
    process.kill(server.pid, 0)
    failures = 0
    if (version === server.version) return
  } catch {
    if (++failures < 2) return
  }
  try {
    process.kill(server.pid, 0)
    const list = await fetch(`${server.origin}/api/sessions?limit=${Number.MAX_SAFE_INTEGER}`, {
      signal: AbortSignal.timeout(5000),
      redirect: 'error',
      headers: { authorization: `Bearer ${server.token}` },
    })
    if (!list.ok || sessionListSchema.parse(await list.json()).sessions.some((s) => s.busy)) return
  } catch (error) {
    // A dead process has no work to interrupt. Leave an unresponsive live instance alone.
    if (error.code !== 'ESRCH') return
  }
  await connect()
}

function trusted(event) {
  const frame = event.senderFrame
  return frame && !frame.detached && frame === win.webContents.mainFrame && frame.origin === server?.origin
}

async function openWindow() {
  win = new BrowserWindow({
    title: 'AgentShell',
    width: 1280,
    height: 840,
    minWidth: 760,
    minHeight: 520,
    backgroundColor: '#141517',
    show: false,
    webPreferences: { ...webPreferences, preload },
  })
  win.webContents.on('will-navigate', (event) => event.preventDefault())
  win.webContents.on('will-redirect', (event) => event.preventDefault())
  win.webContents.setWindowOpenHandler(({ url }) => {
    const link = URL.parse(url)
    if (link?.origin === server.origin && /^\/api\/sessions\/[\da-f-]+\/file$/.test(link.pathname))
      return { action: 'allow', overrideBrowserWindowOptions: { webPreferences } }
    if (link && link.origin !== server.origin && ['http:', 'https:'].includes(link.protocol))
      void shell.openExternal(link.href).catch(() => console.warn('Could not open the external link.'))
    return { action: 'deny' }
  })
  ipcMain.handle('pick-folder', async (event) => {
    if (!trusted(event)) return
    const result = await dialog.showOpenDialog(win, { properties: ['openDirectory'] })
    if (!result.canceled) return result.filePaths[0]
  })
  ipcMain.handle('read-draft', (event, id) => {
    if (trusted(event) && draftId.safeParse(id).success) return drafts.get(id)
  })
  ipcMain.on('save-draft', (event, id, text, expected) => {
    if (!trusted(event) || !draftId.safeParse(id).success || !draftText.safeParse(text).success) return
    if (expected !== undefined && drafts.get(id) !== expected) return
    if (text) drafts.set(id, text)
    else drafts.delete(id)
  })
  ipcMain.on('notify', (event, value) => {
    if (!trusted(event) || win.isFocused() || !Notification.isSupported()) return
    const kind = z.enum(['approval', 'done', 'error']).safeParse(value).data
    if (!kind) return
    const body = {
      approval: 'A tool needs your approval.',
      done: 'Task completed.',
      error: 'Task stopped with an error.',
    }
    const notification = new Notification({ title: 'AgentShell', body: body[kind] })
    notification.on('click', () => win.show())
    notification.show()
  })
  ipcMain.on('attention', (event) => {
    if (trusted(event) && !win.isFocused()) win.flashFrame(true)
  })
  win.on('focus', () => win.flashFrame(false))
  win.on('closed', () => app.quit())
  await connect()
  win.show()
  setInterval(() => {
    checkHealth().catch(() => console.warn('Could not reconnect to AgentShell.'))
  }, 60_000)
}

app.setName('AgentShell')
app
  .whenReady()
  .then(openWindow)
  .catch(() => {
    dialog.showErrorBox('AgentShell', 'Could not open the local server. Check Bun, the build and your server settings.')
    app.exit(1)
  })
