import { execFile } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { app, BrowserWindow, dialog, ipcMain, Menu, Notification, nativeImage, screen, shell, Tray } from 'electron'
import { z } from 'zod'
import { parseReady } from '../src/server/ready.ts'
import { MAX_BODY, pingSchema, sessionIdSchema, sessionListSchema } from '../src/shared/protocol.ts'

const entry = join(import.meta.dirname, '../src/server/main.ts')
const preload = join(import.meta.dirname, 'preload.js')
const icon = join(import.meta.dirname, 'icon.png')
const webPreferences = { nodeIntegration: false, contextIsolation: true, sandbox: true, partition: 'agentshell' }
const isMac = process.platform === 'darwin'
const defaultBounds = { width: 1280, height: 840 }

// A replacement daemon can choose a different port, which changes the renderer's storage origin.
const drafts = new Map()
const draftId = z.union([z.literal('new'), sessionIdSchema])
const draftText = z.string().max(MAX_BODY)
const folderSchema = z.string().refine((value) => !value.includes('\0'))
const boundsSchema = z.strictObject({
  x: z.number().finite(),
  y: z.number().finite(),
  width: z.number().finite().min(760),
  height: z.number().finite().min(520),
  maximized: z.boolean().optional(),
})
const desktopStateSchema = z.strictObject({
  bounds: boundsSchema.optional(),
  lastFolder: folderSchema.min(1).optional(),
})

let win
let tray
let server
let failures = 0
let quitting = false
let boundsTimer
let healthTimer
let checking = false
let desktopState = {}

const statePath = () => join(app.getPath('userData'), 'desktop-state.json')

function loadState() {
  try {
    const raw = JSON.parse(readFileSync(statePath(), 'utf8'))
    const parsed = desktopStateSchema.safeParse(raw)
    return parsed.success ? parsed.data : {}
  } catch {
    return {}
  }
}

function saveState() {
  const path = statePath()
  const tmp = `${path}.${process.pid}.tmp`
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    writeFileSync(tmp, `${JSON.stringify(desktopState, null, 2)}\n`, { mode: 0o600 })
    chmodSync(tmp, 0o600)
    renameSync(tmp, path)
  } catch {
    // Non-sensitive UI state persistence must not break desktop startup or close.
  }
}

function visibleBounds(bounds) {
  if (!bounds) return defaultBounds
  const visible = screen.getAllDisplays().some(({ workArea }) => {
    const overlapX = Math.min(bounds.x + bounds.width, workArea.x + workArea.width) - Math.max(bounds.x, workArea.x)
    const overlapY = Math.min(bounds.y + bounds.height, workArea.y + workArea.height) - Math.max(bounds.y, workArea.y)
    return overlapX >= 80 && overlapY >= 60
  })
  return visible ? { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height } : defaultBounds
}

function persistBounds() {
  if (!win || win.isDestroyed()) return
  const normal = win.getNormalBounds()
  desktopState = {
    ...desktopState,
    bounds: { x: normal.x, y: normal.y, width: normal.width, height: normal.height, maximized: win.isMaximized() },
  }
  saveState()
}

function scheduleBoundsSave() {
  clearTimeout(boundsTimer)
  boundsTimer = setTimeout(persistBounds, 250)
}

function existingFolder(path) {
  if (!path) return undefined
  try {
    return existsSync(path) && statSync(path).isDirectory() ? path : undefined
  } catch {
    return undefined
  }
}

function showWindow() {
  if (!win || win.isDestroyed()) return
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}

function sendCommand(command) {
  if (!win || win.isDestroyed()) return
  showWindow()
  const current = URL.parse(win.webContents.getURL())
  if (current?.origin === server?.origin) win.webContents.send('command', command)
}

async function stopServerProcess(pid) {
  if (!pid) return
  try {
    process.kill(pid, 'SIGTERM')
  } catch (error) {
    if (error.code === 'ESRCH') return
  }
  const deadline = Date.now() + 3000
  while (Date.now() < deadline) {
    try {
      process.kill(pid, 0)
    } catch (error) {
      if (error.code === 'ESRCH') return
    }
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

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

async function restartServer() {
  if (checking) return
  checking = true
  try {
    await stopServerProcess(server?.pid)
    await connect()
    showWindow()
  } finally {
    checking = false
  }
}

async function quitCompletely() {
  quitting = true
  await stopServerProcess(server?.pid)
  app.quit()
}

async function checkHealth() {
  if (checking) return
  checking = true
  try {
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
  } finally {
    checking = false
  }
}

function trusted(event) {
  const frame = event.senderFrame
  return frame && !frame.detached && frame === win.webContents.mainFrame && frame.origin === server?.origin
}

function buildMenu() {
  const restart = () => void restartServer().catch(() => console.warn('Could not restart AgentShell.'))
  const quitAll = () => void quitCompletely()
  const template = [
    ...(isMac
      ? [
          {
            label: app.name,
            submenu: [
              { role: 'about' },
              { type: 'separator' },
              { label: 'Settings…', accelerator: 'CmdOrCtrl+,', click: () => sendCommand('settings') },
              { type: 'separator' },
              { role: 'services' },
              { type: 'separator' },
              { role: 'hide' },
              { role: 'hideOthers' },
              { role: 'unhide' },
              { type: 'separator' },
              { label: 'Quit AgentShell', accelerator: 'CmdOrCtrl+Q', click: () => app.quit() },
              { label: 'Quit AgentShell Completely', accelerator: 'CmdOrCtrl+Shift+Q', click: quitAll },
            ],
          },
        ]
      : []),
    {
      label: 'File',
      submenu: [
        { label: 'New Session', accelerator: 'CmdOrCtrl+N', click: () => sendCommand('new-session') },
        { label: 'Open Folder…', accelerator: 'CmdOrCtrl+O', click: () => sendCommand('open-folder') },
        { type: 'separator' },
        { label: 'Restart Local Server', click: restart },
        ...(!isMac
          ? [
              { label: 'Settings…', accelerator: 'CmdOrCtrl+,', click: () => sendCommand('settings') },
              { type: 'separator' },
            ]
          : []),
        { label: 'Close Window', accelerator: 'CmdOrCtrl+W', click: () => win?.hide() },
        ...(!isMac
          ? [
              { label: 'Quit AgentShell', accelerator: 'CmdOrCtrl+Q', click: () => app.quit() },
              { label: 'Quit AgentShell Completely', accelerator: 'CmdOrCtrl+Shift+Q', click: quitAll },
            ]
          : []),
      ],
    },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        { label: 'Search Sessions', accelerator: 'CmdOrCtrl+K', click: () => sendCommand('search') },
        { label: 'Toggle Sidebar', accelerator: 'CmdOrCtrl+B', click: () => sendCommand('toggle-sidebar') },
        { label: 'Toggle Workspace Panel', accelerator: 'CmdOrCtrl+Shift+E', click: () => sendCommand('toggle-panel') },
        { type: 'separator' },
        { role: 'reload' },
        { role: 'forceReload' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: 'Window',
      submenu: [
        { role: 'minimize' },
        { role: 'zoom' },
        { type: 'separator' },
        { label: 'Show AgentShell', click: showWindow },
      ],
    },
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

function createTray() {
  try {
    const trayIcon = nativeImage.createFromPath(icon).resize({ width: 16, height: 16 })
    tray = new Tray(trayIcon)
    tray.setToolTip('AgentShell')
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: 'Show AgentShell', click: showWindow },
        { type: 'separator' },
        { label: 'New Session', click: () => sendCommand('new-session') },
        { label: 'Open Folder…', click: () => sendCommand('open-folder') },
        { type: 'separator' },
        {
          label: 'Restart Local Server',
          click: () => void restartServer().catch(() => console.warn('Could not restart AgentShell.')),
        },
        { label: 'Quit AgentShell', click: () => app.quit() },
        { label: 'Quit AgentShell Completely', click: () => void quitCompletely() },
      ]),
    )
    if (!isMac) tray.on('click', showWindow)
  } catch {
    // Headless Linux or environments without a system tray can still run normally.
  }
}

function registerIpc() {
  ipcMain.handle('pick-folder', async (event) => {
    if (!trusted(event)) return
    const result = await dialog.showOpenDialog(win, { properties: ['openDirectory'] })
    if (!result.canceled) return result.filePaths[0]
  })
  ipcMain.handle('last-folder', (event) => {
    if (!trusted(event)) return
    return existingFolder(desktopState.lastFolder)
  })
  ipcMain.on('remember-folder', (event, raw) => {
    if (!trusted(event)) return
    const parsed = folderSchema.safeParse(raw)
    if (!parsed.success) return
    const value = parsed.data.trim()
    if (value) desktopState = { ...desktopState, lastFolder: value }
    else {
      const { lastFolder: _removed, ...rest } = desktopState
      desktopState = rest
    }
    saveState()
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
    notification.on('click', showWindow)
    notification.show()
  })
  ipcMain.on('attention', (event) => {
    if (trusted(event) && !win.isFocused()) win.flashFrame(true)
  })
}

async function openWindow() {
  desktopState = loadState()
  if (isMac) app.dock.setIcon(icon)
  const bounds = visibleBounds(desktopState.bounds)
  win = new BrowserWindow({
    title: 'AgentShell',
    ...bounds,
    minWidth: 760,
    minHeight: 520,
    backgroundColor: '#141517',
    icon,
    show: false,
    ...(isMac ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 16, y: 18 } } : {}),
    webPreferences: { ...webPreferences, preload },
  })
  if (desktopState.bounds?.maximized) win.maximize()
  win.on('resize', scheduleBoundsSave)
  win.on('move', scheduleBoundsSave)
  win.on('maximize', scheduleBoundsSave)
  win.on('unmaximize', scheduleBoundsSave)
  win.on('close', (event) => {
    clearTimeout(boundsTimer)
    persistBounds()
    if (!quitting) {
      event.preventDefault()
      win.hide()
    }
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
  win.on('focus', () => win.flashFrame(false))
  buildMenu()
  if (!tray) createTray()
  await connect()
  win.show()
  clearInterval(healthTimer)
  healthTimer = setInterval(() => {
    checkHealth().catch(() => console.warn('Could not reconnect to AgentShell.'))
  }, 60_000)
}

app.setName('AgentShell')
if (!app.requestSingleInstanceLock()) {
  app.exit(0)
} else {
  app.on('second-instance', showWindow)
  app.on('activate', () => {
    if (win && !win.isDestroyed()) showWindow()
    else void openWindow()
  })
  app.on('window-all-closed', () => {
    if (quitting || !isMac) app.quit()
  })
  app.on('before-quit', () => {
    quitting = true
    clearTimeout(boundsTimer)
    persistBounds()
  })
  registerIpc()
  app
    .whenReady()
    .then(openWindow)
    .catch(() => {
      dialog.showErrorBox(
        'AgentShell',
        'Could not open the local server. Check Bun, the build and your server settings.',
      )
      app.exit(1)
    })
}
