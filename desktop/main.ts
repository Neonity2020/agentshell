import { execFile, spawn } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, sep } from 'node:path'
import { promisify } from 'node:util'
import {
  app,
  BrowserWindow,
  type BrowserWindowConstructorOptions,
  dialog,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  ipcMain,
  Menu,
  type MenuItemConstructorOptions,
  type MessageBoxOptions,
  Notification,
  nativeImage,
  screen,
  shell,
  Tray,
} from 'electron'
import { z } from 'zod'
import { localeNames, messages } from '../src/lib/messages.ts'
import { parseReady } from '../src/server/ready.ts'
import {
  type Locale,
  localeSchema,
  MAX_BODY,
  pingSchema,
  sessionIdSchema,
  sessionListSchema,
} from '../src/shared/protocol.ts'
import {
  checkForUpdate,
  confirmAndInstallUpdate,
  downloadUpdate,
  isUpdateEnabled,
  UPDATE_INTERVAL_MS,
  type VerifiedUpdate,
} from './update.ts'

const isMac = process.platform === 'darwin'
const isWindows = process.platform === 'win32'
const packaged = app.isPackaged
const root = packaged ? process.resourcesPath : join(import.meta.dirname, '..')
// The packaged client carries its own Bun runtime, bundled server and built web assets; nothing is read from the repo.
const entry = packaged ? join(process.resourcesPath, 'server', 'main.js') : join(root, 'src', 'server', 'main.ts')
const staticDir = packaged ? join(process.resourcesPath, 'web') : join(root, 'dist')
const bunExecutable = packaged
  ? join(process.resourcesPath, 'runtime', isWindows ? 'bun.exe' : 'bun')
  : (process.env.AGENTSHELL_BUN ?? 'bun')
const appDir = packaged ? join(process.resourcesPath, 'app') : import.meta.dirname
const preload = join(appDir, packaged ? 'preload.cjs' : 'preload.js')
const icon = join(appDir, 'icon.png')
const webPreferences = { nodeIntegration: false, contextIsolation: true, sandbox: true, partition: 'agentshell' }
const defaultBounds = { width: 1280, height: 840 }

// A replacement daemon can choose a different port, which changes the renderer's storage origin.
const drafts = new Map<string, string>()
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
  locale: localeSchema.optional().catch(undefined),
  lastFolder: folderSchema.min(1).optional(),
})
type DesktopState = z.infer<typeof desktopStateSchema>
type Bounds = { x?: number; y?: number; width: number; height: number }

interface Server {
  url: string
  port: number
  pid: number
  version: string
  origin: string
  token: string | null
}

type Timer = ReturnType<typeof setTimeout>
// Roles whose label comes from the localized native menu texts.
type MenuRole =
  | 'about'
  | 'services'
  | 'hide'
  | 'hideOthers'
  | 'unhide'
  | 'undo'
  | 'redo'
  | 'cut'
  | 'copy'
  | 'paste'
  | 'pasteAndMatchStyle'
  | 'delete'
  | 'selectAll'
  | 'showSubstitutions'
  | 'toggleSmartQuotes'
  | 'toggleSmartDashes'
  | 'toggleTextReplacement'
  | 'startSpeaking'
  | 'stopSpeaking'
  | 'reload'
  | 'forceReload'
  | 'resetZoom'
  | 'zoomIn'
  | 'zoomOut'
  | 'minimize'
  | 'zoom'

let win: BrowserWindow | undefined
let tray: Tray | undefined
let server: Server | undefined
let failures = 0
let quitting = false
let boundsTimer: Timer | undefined
let healthTimer: Timer | undefined
let checking = false
let updateTimer: Timer | undefined
let updateWork: Promise<void> | undefined
let pendingUpdate: VerifiedUpdate | undefined
let dismissedVersion: string | undefined
let upgrading = false
let offeringUpdate = false
let desktopState: DesktopState = {}

const statePath = () => join(app.getPath('userData'), 'desktop-state.json')

/** A signal proves a process is alive; errno is the only way to tell a dead one apart. */
function errno(error: unknown) {
  return error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : undefined
}

function loadState(): DesktopState {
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

function visibleBounds(bounds: z.infer<typeof boundsSchema> | undefined): Bounds {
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

function existingFolder(path: string | undefined) {
  if (!path) return undefined
  try {
    const cwd = realpathSync(path)
    const home = realpathSync(process.env.AGENTSHELL_HOME ?? join(homedir(), '.agentshell'))
    const bots = join(home, 'bots')
    const fold = (value: string) => (isWindows ? value.toLowerCase() : value)
    const target = fold(cwd)
    const botsRoot = fold(bots)
    if (target === botsRoot || target.startsWith(botsRoot + sep)) return undefined
    return statSync(cwd).isDirectory() ? path : undefined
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

function sendCommand(command: string) {
  if (!win || win.isDestroyed()) return
  showWindow()
  const current = URL.parse(win.webContents.getURL())
  if (current?.origin === server?.origin) win.webContents.send('command', command)
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

async function processAlive(pid: number) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return errno(error) !== 'ESRCH'
  }
}

async function stopServerProcess(pid: number | undefined) {
  if (!pid) return
  if (isWindows) {
    // Windows has no SIGTERM delivery to detached console-less processes; kill the whole tree so tool children die too.
    const taskkill = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe')
    await new Promise<void>((resolve) => {
      execFile(taskkill, ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => resolve())
    })
  } else {
    try {
      process.kill(pid, 'SIGTERM')
    } catch (error) {
      if (errno(error) === 'ESRCH') return
    }
  }
  const deadline = Date.now() + 3000
  while (Date.now() < deadline) {
    if (!(await processAlive(pid))) return
    await wait(50)
  }
  try {
    process.kill(pid, 'SIGKILL')
  } catch (error) {
    if (errno(error) !== 'ESRCH') console.warn('Could not stop the local server.')
  }
}

async function connect(window: BrowserWindow) {
  const { stdout } = await promisify(execFile)(bunExecutable, [entry, '--background'], {
    cwd: packaged ? process.resourcesPath : root,
    env: { ...process.env, AGENTSHELL_STATIC_DIR: staticDir },
    // Rosetta can spend most of the normal startup budget translating a newly installed Bun.
    timeout: packaged && isMac && app.runningUnderARM64Translation ? 90_000 : 40_000,
    windowsHide: true,
    maxBuffer: 1024 * 1024,
  })
  const ready = parseReady(stdout.trim())
  if (!ready) throw new Error('Invalid server announcement.')
  const url = new URL(ready.url)
  const previous = URL.parse(window.webContents.getURL())
  if (previous && previous.origin === server?.origin) url.pathname = previous.pathname
  server = { ...ready, origin: url.origin, token: url.searchParams.get('token') }
  await window.loadURL(url.href)
  failures = 0
}

async function restartServer() {
  if (checking || !win) return
  const window = win
  checking = true
  try {
    await stopServerProcess(server?.pid)
    await connect(window)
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
  if (checking || !win || !server) return
  const window = win
  const active = server
  checking = true
  try {
    try {
      const ping = await fetch(`${active.origin}/api/ping`, { signal: AbortSignal.timeout(5000), redirect: 'error' })
      if (!ping.ok) throw new Error('Ping failed.')
      const { version } = pingSchema.parse(await ping.json())
      // Another instance can take the same port and version with a new token.
      process.kill(active.pid, 0)
      failures = 0
      if (version === active.version) return
    } catch {
      if (++failures < 2) return
    }
    try {
      process.kill(active.pid, 0)
      const list = await fetch(`${active.origin}/api/sessions?limit=${Number.MAX_SAFE_INTEGER}`, {
        signal: AbortSignal.timeout(5000),
        redirect: 'error',
        headers: { authorization: `Bearer ${active.token}` },
      })
      if (!list.ok || sessionListSchema.parse(await list.json()).sessions.some((s) => s.busy)) return
    } catch (error) {
      // A dead process has no work to interrupt. Leave an unresponsive live instance alone.
      if (errno(error) !== 'ESRCH') return
    }
    await connect(window)
  } finally {
    checking = false
  }
}

function updateDialog(options: MessageBoxOptions) {
  if (!win || win.isDestroyed()) return dialog.showMessageBox(options)
  return dialog.showMessageBox(win, options)
}

async function showUpdateMessage(options: MessageBoxOptions) {
  try {
    await updateDialog(options)
  } catch {
    // A closed window must not leave an unhandled rejection from an update prompt.
  }
}

async function serverIdle() {
  if (!server) return false
  const active = server
  try {
    process.kill(active.pid, 0)
  } catch (error) {
    return errno(error) === 'ESRCH'
  }
  try {
    const ping = await fetch(`${active.origin}/api/ping`, {
      signal: AbortSignal.timeout(5000),
      redirect: 'error',
    })
    if (!ping.ok || pingSchema.parse(await ping.json()).version !== active.version) return false
    const list = await fetch(`${active.origin}/api/sessions?limit=${Number.MAX_SAFE_INTEGER}`, {
      signal: AbortSignal.timeout(5000),
      redirect: 'error',
      headers: { authorization: `Bearer ${active.token}` },
    })
    if (!list.ok) return false
    return !sessionListSchema.parse(await list.json()).sessions.some((session) => session.busy)
  } catch {
    return false
  }
}

function startInstaller(args: string[]) {
  return new Promise<void>((resolve, reject) => {
    const runtime = join(process.resourcesPath, 'runtime', isWindows ? 'bun.exe' : 'bun')
    const script = join(process.resourcesPath, 'server', 'install.js')
    if (!existsSync(runtime) || !existsSync(script)) {
      reject(new Error('The update helper is missing.'))
      return
    }
    const child = spawn(runtime, [script, ...args], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      cwd: process.resourcesPath,
    })
    child.once('error', reject)
    child.once('spawn', () => {
      child.unref()
      resolve()
    })
  })
}

/** The renderer only sees that a verified archive is waiting; paths and hashes stay in the main process. */
function updateState() {
  return pendingUpdate ? { version: pendingUpdate.version } : null
}

function sendUpdateState() {
  if (win && !win.isDestroyed()) win.webContents.send('update', updateState())
}

async function offerAndInstall(update: VerifiedUpdate) {
  if (offeringUpdate || upgrading) return
  offeringUpdate = true
  try {
    await offerUpdate(update)
  } finally {
    offeringUpdate = false
  }
}

async function offerUpdate(update: VerifiedUpdate) {
  const t = messages[currentLocale()].native.update
  let result: Awaited<ReturnType<typeof confirmAndInstallUpdate>>
  try {
    result = await confirmAndInstallUpdate({
      update,
      platform: process.platform,
      exePath: app.getPath('exe'),
      oldPid: process.pid,
      userData: app.getPath('userData'),
      prompt: async () => {
        try {
          const answer = await updateDialog({
            type: 'info',
            title: t.title,
            message: t.ready(update.version),
            buttons: [t.later, t.restart],
            defaultId: 0,
            cancelId: 0,
            noLink: true,
          })
          return answer.response === 1 ? 'install' : 'later'
        } catch {
          return 'later'
        }
      },
      confirmIdle: serverIdle,
      launchInstaller: startInstaller,
    })
  } catch {
    if (upgrading) return
    await showUpdateMessage({ type: 'error', title: t.title, message: t.failed, buttons: [t.ok], noLink: true })
    return
  }
  if (result === 'later') {
    dismissedVersion = update.version
    return
  }
  if (result === 'busy') {
    await showUpdateMessage({ type: 'warning', title: t.title, message: t.busy, buttons: [t.ok], noLink: true })
    return
  }
  if (result === 'not_writable') {
    await showUpdateMessage({ type: 'warning', title: t.title, message: t.notWritable, buttons: [t.ok], noLink: true })
    return
  }
  upgrading = true
  quitting = true
  clearInterval(updateTimer)
  clearInterval(healthTimer)
  clearTimeout(boundsTimer)
  persistBounds()
  await stopServerProcess(server?.pid)
  app.quit()
}

async function checkForUpdates({ manual = false }: { manual?: boolean } = {}) {
  if (!isUpdateEnabled({ packaged, platform: process.platform, arch: process.arch, env: process.env })) return
  if (updateWork) return updateWork
  updateWork = (async () => {
    const t = () => messages[currentLocale()].native.update
    try {
      if (pendingUpdate && existsSync(pendingUpdate.zipPath)) {
        if (manual || dismissedVersion !== pendingUpdate.version) await offerAndInstall(pendingUpdate)
        return
      }
      pendingUpdate = undefined
      sendUpdateState()
      const available = await checkForUpdate({
        currentVersion: app.getVersion(),
        platform: process.platform,
        arch: process.arch,
        fetchImpl: fetch,
      })
      if (!available) {
        if (manual) {
          const text = t()
          await showUpdateMessage({
            type: 'info',
            title: text.title,
            message: text.upToDate(app.getVersion()),
            buttons: [text.ok],
            noLink: true,
          })
        }
        return
      }
      const archive = await downloadUpdate(available, {
        cacheDir: join(app.getPath('userData'), 'updates'),
        fetchImpl: fetch,
      })
      pendingUpdate = archive
      sendUpdateState()
      if (manual || dismissedVersion !== archive.version) await offerAndInstall(archive)
    } catch {
      if (manual) {
        const text = t()
        await showUpdateMessage({
          type: 'error',
          title: text.title,
          message: text.checkFailed,
          buttons: [text.ok],
          noLink: true,
        })
      }
    } finally {
      updateWork = undefined
    }
  })()
  return updateWork
}

function trusted(event: IpcMainEvent | IpcMainInvokeEvent) {
  if (!win || win.isDestroyed()) return false
  const frame = event.senderFrame
  return frame && !frame.detached && frame === win.webContents.mainFrame && frame.origin === server?.origin
}

function currentLocale(): Locale {
  return desktopState.locale ?? (/^zh(?:-|$)/i.test(app.getLocale()) ? 'zh-CN' : 'en')
}

function setLocale(locale: Locale) {
  desktopState.locale = locale
  saveState()
  buildMenu()
  if (win && !win.isDestroyed() && URL.parse(win.webContents.getURL())?.origin === server?.origin)
    win.webContents.send('locale', locale)
}

function buildMenu() {
  const locale = currentLocale()
  const { native: t, newBotChat } = messages[locale]
  const action = (role: MenuRole): MenuItemConstructorOptions => ({ role, label: t[role] })
  const restart = () => void restartServer().catch(() => console.warn('Could not restart AgentShell.'))
  const quitAll = () => void quitCompletely()
  const checkUpdates = () => void checkForUpdates({ manual: true })
  const template: MenuItemConstructorOptions[] = [
    ...(isMac
      ? [
          {
            label: app.name,
            submenu: [
              action('about'),
              { label: t.update.check, click: checkUpdates },
              { type: 'separator' as const },
              { label: t.settings, accelerator: 'CmdOrCtrl+,', click: () => sendCommand('settings') },
              { type: 'separator' as const },
              action('services'),
              { type: 'separator' as const },
              action('hide'),
              action('hideOthers'),
              action('unhide'),
              { type: 'separator' as const },
              { label: t.quit, accelerator: 'CmdOrCtrl+Q', click: () => app.quit() },
              { label: t.quitAll, accelerator: 'CmdOrCtrl+Shift+Q', click: quitAll },
            ],
          },
        ]
      : []),
    {
      label: t.file,
      submenu: [
        { label: newBotChat, accelerator: 'CmdOrCtrl+N', click: () => sendCommand('new-session') },
        { label: t.openFolder, accelerator: 'CmdOrCtrl+O', click: () => sendCommand('open-folder') },
        { type: 'separator' },
        { label: t.restart, click: restart },
        { label: t.update.check, click: checkUpdates },
        ...(!isMac
          ? [
              { label: t.settings, accelerator: 'CmdOrCtrl+,', click: () => sendCommand('settings') },
              { type: 'separator' as const },
            ]
          : []),
        { label: t.closeWindow, accelerator: 'CmdOrCtrl+W', click: () => win?.hide() },
        ...(!isMac
          ? [
              { label: t.quit, accelerator: 'CmdOrCtrl+Q', click: () => app.quit() },
              { label: t.quitAll, accelerator: 'CmdOrCtrl+Shift+Q', click: quitAll },
            ]
          : []),
      ],
    },
    {
      label: t.edit,
      submenu: [
        action('undo'),
        action('redo'),
        { type: 'separator' },
        action('cut'),
        action('copy'),
        action('paste'),
        ...(isMac ? [action('pasteAndMatchStyle')] : []),
        action('delete'),
        ...(!isMac ? [{ type: 'separator' as const }] : []),
        action('selectAll'),
        ...(isMac
          ? [
              { type: 'separator' as const },
              {
                label: t.substitutions,
                submenu: [
                  action('showSubstitutions'),
                  { type: 'separator' as const },
                  action('toggleSmartQuotes'),
                  action('toggleSmartDashes'),
                  action('toggleTextReplacement'),
                ],
              },
              { label: t.speech, submenu: [action('startSpeaking'), action('stopSpeaking')] },
            ]
          : []),
      ],
    },
    {
      label: t.view,
      submenu: [
        { label: t.search, accelerator: 'CmdOrCtrl+K', click: () => sendCommand('search') },
        { label: t.sidebar, accelerator: 'CmdOrCtrl+B', click: () => sendCommand('toggle-sidebar') },
        { label: t.panel, accelerator: 'CmdOrCtrl+Shift+E', click: () => sendCommand('toggle-panel') },
        { type: 'separator' },
        {
          label: messages[locale].language,
          submenu: localeSchema.options.map((value) => ({
            type: 'radio' as const,
            label: localeNames[value],
            checked: value === locale,
            click: () => setLocale(value),
          })),
        },
        { type: 'separator' },
        action('reload'),
        action('forceReload'),
        { type: 'separator' },
        action('resetZoom'),
        action('zoomIn'),
        action('zoomOut'),
        { type: 'separator' },
        { role: 'togglefullscreen', label: t.fullscreen },
      ],
    },
    {
      label: t.window,
      submenu: [
        action('minimize'),
        // The zoom role is macOS-only; Windows/Linux get an explicit maximize/restore toggle.
        isMac
          ? action('zoom')
          : {
              label: t.maximize,
              click: () => {
                if (!win || win.isDestroyed()) return
                if (win.isMaximized()) win.unmaximize()
                else win.maximize()
              },
            },
        { type: 'separator' },
        { label: t.show, click: showWindow },
      ],
    },
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
  try {
    if (!tray) {
      const trayIcon = nativeImage.createFromPath(icon).resize({ width: 16, height: 16 })
      tray = new Tray(trayIcon)
      tray.setToolTip('AgentShell')
      if (!isMac) tray.on('click', showWindow)
    }
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: t.show, click: showWindow },
        { type: 'separator' },
        { label: newBotChat, click: () => sendCommand('new-session') },
        { label: t.openFolder, click: () => sendCommand('open-folder') },
        { type: 'separator' },
        { label: t.restart, click: restart },
        { label: t.update.check, click: checkUpdates },
        { label: t.quit, click: () => app.quit() },
        { label: t.quitAll, click: quitAll },
      ]),
    )
  } catch {
    // Headless Linux or environments without a system tray can still run normally.
  }
}

function registerIpc() {
  ipcMain.on('get-locale', (event: IpcMainEvent) => {
    if (trusted(event)) event.sender.send('locale', currentLocale())
  })
  ipcMain.on('set-locale', (event: IpcMainEvent, raw: unknown) => {
    if (!trusted(event)) return
    const locale = localeSchema.safeParse(raw).data
    if (locale) setLocale(locale)
  })
  ipcMain.handle('pick-folder', async (event: IpcMainInvokeEvent) => {
    const window = win
    if (!trusted(event) || !window) return
    const result = await dialog.showOpenDialog(window, {
      title: messages[currentLocale()].native.openFolder,
      properties: isMac ? ['openDirectory', 'createDirectory'] : ['openDirectory'],
    })
    if (!result.canceled) return result.filePaths[0]
  })
  ipcMain.handle('last-folder', (event: IpcMainInvokeEvent) => {
    if (!trusted(event)) return
    return existingFolder(desktopState.lastFolder)
  })
  ipcMain.on('remember-folder', (event: IpcMainEvent, raw: unknown) => {
    if (!trusted(event)) return
    const parsed = folderSchema.safeParse(raw)
    if (!parsed.success) return
    const value = parsed.data.trim()
    if (value) {
      if (!existingFolder(value)) return
      desktopState = { ...desktopState, lastFolder: value }
    } else {
      const { lastFolder: _removed, ...rest } = desktopState
      desktopState = rest
    }
    saveState()
  })
  ipcMain.handle('read-draft', (event: IpcMainInvokeEvent, id: unknown) => {
    const key = draftId.safeParse(id)
    if (trusted(event) && key.success) return drafts.get(key.data)
  })
  ipcMain.on('save-draft', (event: IpcMainEvent, id: unknown, text: unknown, expected: unknown) => {
    if (!trusted(event)) return
    const key = draftId.safeParse(id)
    const value = draftText.safeParse(text)
    if (!key.success || !value.success) return
    if (expected !== undefined && drafts.get(key.data) !== expected) return
    if (value.data) drafts.set(key.data, value.data)
    else drafts.delete(key.data)
  })
  ipcMain.on('notify', (event: IpcMainEvent, value: unknown) => {
    if (!trusted(event) || !win || win.isFocused() || !Notification.isSupported()) return
    const kind = z.enum(['approval', 'done', 'error']).safeParse(value).data
    if (!kind) return
    const body = messages[currentLocale()].native.notification
    const notification = new Notification({ title: 'AgentShell', body: body[kind] })
    notification.on('click', showWindow)
    notification.show()
  })
  ipcMain.on('attention', (event: IpcMainEvent) => {
    if (trusted(event) && win && !win.isFocused()) win.flashFrame(true)
  })
  ipcMain.on('get-update', (event: IpcMainEvent) => {
    if (trusted(event)) event.sender.send('update', updateState())
  })
  ipcMain.handle('install-update', async (event: IpcMainInvokeEvent) => {
    if (!trusted(event) || !pendingUpdate) return
    await offerAndInstall(pendingUpdate)
  })
}

async function openWindow() {
  desktopState = loadState()
  if (isMac) app.dock?.setIcon(icon)
  const bounds = visibleBounds(desktopState.bounds)
  const chrome: BrowserWindowConstructorOptions = isMac
    ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 16, y: 18 } }
    : {}
  const window = new BrowserWindow({
    title: 'AgentShell',
    ...bounds,
    minWidth: 760,
    minHeight: 520,
    backgroundColor: '#141517',
    icon,
    show: false,
    ...chrome,
    webPreferences: { ...webPreferences, preload },
  })
  win = window
  if (desktopState.bounds?.maximized) window.maximize()
  window.on('resize', scheduleBoundsSave)
  window.on('move', scheduleBoundsSave)
  window.on('maximize', scheduleBoundsSave)
  window.on('unmaximize', scheduleBoundsSave)
  window.on('close', (event) => {
    clearTimeout(boundsTimer)
    persistBounds()
    if (!quitting) {
      event.preventDefault()
      window.hide()
    }
  })
  window.webContents.on('will-navigate', (event) => event.preventDefault())
  window.webContents.on('will-redirect', (event) => event.preventDefault())
  window.webContents.setWindowOpenHandler(({ url }) => {
    const link = URL.parse(url)
    const origin = server?.origin
    if (origin && link?.origin === origin && /^\/api\/sessions\/[\da-f-]+\/file$/.test(link.pathname))
      return { action: 'allow', overrideBrowserWindowOptions: { webPreferences } }
    if (origin && link && link.origin !== origin && ['http:', 'https:'].includes(link.protocol))
      void shell.openExternal(link.href).catch(() => console.warn('Could not open the external link.'))
    return { action: 'deny' }
  })
  window.on('focus', () => window.flashFrame(false))
  buildMenu()
  await connect(window)
  window.show()
  clearInterval(healthTimer)
  healthTimer = setInterval(() => {
    checkHealth().catch(() => console.warn('Could not reconnect to AgentShell.'))
  }, 60_000)
  if (isUpdateEnabled({ packaged, platform: process.platform, arch: process.arch, env: process.env })) {
    clearInterval(updateTimer)
    updateTimer = setInterval(() => void checkForUpdates().catch(() => {}), UPDATE_INTERVAL_MS)
    void checkForUpdates().catch(() => {})
  }
}

app.setName('AgentShell')
if (isWindows) app.setAppUserModelId('com.agentshell.desktop')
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
    clearInterval(updateTimer)
    persistBounds()
  })
  registerIpc()
  app
    .whenReady()
    .then(openWindow)
    .catch(() => {
      dialog.showErrorBox('AgentShell', messages[currentLocale()].native.startupError)
      app.exit(1)
    })
}
