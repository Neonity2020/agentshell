import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { OpenDialogOptions } from 'electron'
import { _electron } from 'playwright'
import { readPrivateJson } from '../../src/server/fs'
import { serverIdentity } from '../../src/server/ready'
import { SessionStore } from '../../src/server/store'
import { createdSessionSchema, pingSchema } from '../../src/shared/protocol'
import { fixture } from '../agent/fixture'
import { checkExtensions } from './extensions'

using f = fixture()
const record = join(f.home, 'server.json')
const userData = join(f.root, 'electron')
const desktopStateFile = join(userData, 'desktop-state.json')
const server = () => serverIdentity.parse(readPrivateJson(record))
const previous = join(f.root, 'previous project')
mkdirSync(previous)
const history = await SessionStore.create(f.home, { cwd: previous, model: f.input.model, approvalMode: 'ask' })
history.release()
mkdirSync(userData)
writeFileSync(desktopStateFile, JSON.stringify({ locale: 'unsupported', lastFolder: f.root }), { mode: 0o600 })
const launch = () =>
  _electron.launch({
    args: ['desktop/main.ts', `--user-data-dir=${userData}`],
    env: {
      ...process.env,
      PATH: process.env.PATH ?? '',
      HOME: f.root,
      USERPROFILE: f.root,
      AGENTSHELL_HOME: f.home,
      AGENTSHELL_STATIC_DIR: resolve('dist'),
      AGENTSHELL_PORT: '0',
      AGENTSHELL_DISABLE_UPDATES: '1',
    },
  })
const desktop = await launch()
let stopped: number | undefined
let closed = false
try {
  const page = await desktop.firstWindow({ timeout: 15000 })
  page.setDefaultTimeout(8000)
  const connected = (label = 'Connected') => page.getByText(label, { exact: true }).waitFor()
  const message = page.getByRole('textbox', { name: 'Message' })
  const hasDraft = (text: string) =>
    page.waitForFunction((value) => document.querySelector('textarea')?.value === value, text)
  const systemLocale = await desktop.evaluate(({ app }) => app.getLocale())
  const initial = /^zh(?:-|$)/i.test(systemLocale) ? 'zh-CN' : 'en'
  const defaultBot = page.locator('.picker summary').getByText('Bots · Default')
  const project = page.locator('.picker summary').getByText('work', { exact: true })
  await defaultBot.waitFor()
  assert.equal(await page.locator('html').getAttribute('lang'), initial)
  if (initial === 'zh-CN') {
    await page.getByRole('link', { name: '设置' }).click()
    await page.waitForURL('**/settings')
    await page.getByLabel('语言', { exact: true }).selectOption('en')
    await page.getByLabel('Language', { exact: true }).waitFor()
    await page.getByRole('link', { name: 'New bot chat' }).click()
    await page.waitForURL((url) => url.pathname === '/')
    await defaultBot.waitFor()
  }
  await connected()
  assert(!page.url().includes('token'))
  assert.equal(await page.evaluate(() => window.agentShell?.platform), process.platform)
  assert.equal(
    await page.evaluate(
      () =>
        typeof window.agentShell?.lastFolder === 'function' &&
        typeof window.agentShell?.rememberFolder === 'function' &&
        typeof window.agentShell?.onCommand === 'function' &&
        typeof window.agentShell?.onUpdate === 'function' &&
        typeof window.agentShell?.installUpdate === 'function',
    ),
    true,
  )
  assert(await page.evaluate(() => !('require' in window) && !('process' in window)))
  // No update is ready in the smoke environment, so the sidebar entry must stay hidden.
  assert.equal(await page.getByRole('button', { name: /Update to/ }).count(), 0)
  const first = server()
  await desktop.evaluate(({ BrowserWindow, dialog }, path) => {
    const win = BrowserWindow.getAllWindows()[0]
    win?.webContents.setBackgroundThrottling(false)
    win?.hide()
    dialog.showOpenDialog = async (_window, options?: OpenDialogOptions) => {
      if (!options?.properties?.includes('openDirectory')) throw new Error('Expected the folder picker')
      if (process.platform === 'darwin' && !options.properties.includes('createDirectory'))
        throw new Error('Missing folder creation')
      return { canceled: false, filePaths: [path] }
    }
  }, f.cwd)
  await page.getByRole('button', { name: 'New project' }).click()
  const projectPath = page.getByRole('dialog', { name: 'New project' }).getByLabel('Project path')
  assert.equal(
    await projectPath.getAttribute('placeholder'),
    process.platform === 'win32' ? 'C:\\path\\to\\project' : '/path/to/project',
  )
  await page.getByRole('button', { name: f.root, exact: true }).waitFor()
  assert.equal(await page.getByRole('button', { name: previous, exact: true }).count(), 1)
  await page.getByRole('button', { name: 'Browse folders…' }).click()
  await project.waitFor()
  await page.reload()
  await connected()
  await defaultBot.waitFor()
  await page.getByLabel('Choose workspace').click()
  await page.getByRole('button', { name: f.cwd, exact: true }).click()
  await project.waitFor()
  assert(existsSync(desktopStateFile))
  if (process.platform !== 'win32') assert.equal(statSync(desktopStateFile).mode & 0o777, 0o600)
  assert.equal(JSON.parse(readFileSync(desktopStateFile, 'utf8')).lastFolder, f.cwd)
  const bots = join(f.home, 'bots')
  const alias = join(f.root, 'linked-bot')
  mkdirSync(join(bots, 'Notes'), { recursive: true })
  symlinkSync(join(bots, 'Notes'), alias)
  for (const invalid of [bots, join(bots, 'Notes'), alias]) {
    await page.getByLabel('Choose workspace').click()
    await page.getByLabel('Project path').fill(invalid)
    await page.getByRole('button', { name: 'Use path' }).click()
    await page.locator('.picker').getByRole('alert').waitFor()
    await page.getByRole('button', { name: f.cwd, exact: true }).waitFor()
    assert.equal(await page.getByRole('button', { name: invalid, exact: true }).count(), 0)
    await page.getByRole('button', { name: 'Default', exact: true }).click()
    assert.equal(JSON.parse(readFileSync(desktopStateFile, 'utf8')).lastFolder, f.cwd)
  }

  const sendCommand = (command: string) =>
    desktop.evaluate(({ BrowserWindow }, name) => {
      BrowserWindow.getAllWindows()[0]?.webContents.send('command', name)
    }, command)
  await sendCommand('toggle-sidebar')
  await page.getByRole('button', { name: 'Toggle sidebar', expanded: false }).waitFor()
  await sendCommand('toggle-sidebar')
  await page.getByRole('button', { name: 'Toggle sidebar', expanded: true }).waitFor()
  await sendCommand('search')
  await page.getByRole('dialog', { name: 'Search sessions' }).waitFor()
  await page.keyboard.press('Escape')
  await sendCommand('settings')
  await page.waitForURL('**/settings')
  assert.equal(await page.locator('.sidebar select').count(), 0)
  await page.getByLabel('Default model').fill('unsaved')
  await page.getByLabel('Theme', { exact: true }).selectOption('light')
  await page.locator('html[data-theme="light"]').waitFor()
  assert.equal(await page.getByLabel('Default model').inputValue(), 'unsaved')
  await page.getByLabel('Theme', { exact: true }).selectOption('dark')
  await page.locator('html[data-theme="dark"]').waitFor()
  await page.getByRole('button', { name: 'Save settings' }).click()
  await page.getByText('Use provider/model for each model ID.').waitFor()
  await page.getByRole('link', { name: 'Bot persona' }).click()
  await page.getByRole('combobox', { name: 'Bot', exact: true }).selectOption('Notes')
  await page.getByLabel('Role', { exact: true }).fill('笔记助手')
  const switchToChinese = () =>
    desktop.evaluate(({ Menu }) => {
      const view = Menu.getApplicationMenu()?.items.find((item) => item.label === 'View')?.submenu
      const languages = view?.items.find((item) => item.label === 'Language')?.submenu
      languages?.items.find((item) => item.label === '简体中文')?.click()
    })
  await switchToChinese()
  const personas = page.getByRole('region', { name: 'Bot 人格设定' })
  assert.equal(await personas.getByLabel('角色定位').inputValue(), '笔记助手')
  await personas.getByRole('button', { name: '保存设定' }).click()
  await page.getByText('人格设定已保存，从下一轮生效。').waitFor()
  await page.getByRole('link', { name: '常规' }).click()
  await page.getByLabel('语言', { exact: true }).selectOption('en')
  await page.getByLabel('Language', { exact: true }).selectOption('zh-CN')
  await page.getByText('每个模型 ID 都须使用 provider/model 格式。').waitFor()
  assert.equal(await page.getByLabel('默认模型').inputValue(), 'unsaved')
  await page.getByRole('button', { name: '添加服务商' }).click()
  const providerDialog = page.getByRole('dialog', { name: '添加服务商' })
  await providerDialog.getByLabel('服务商名称').fill('网关')
  await providerDialog.getByLabel('API 协议').selectOption('openai-responses')
  await providerDialog.getByText(/自动追加 \/responses/).waitFor()
  await providerDialog.getByLabel('基础 URL').fill('https://offline.invalid/v1')
  await providerDialog.getByLabel('模型 ID').fill('team/chat')
  await providerDialog.getByRole('button', { name: '保存服务商' }).click()
  await providerDialog.getByText(/请输入 API 密钥/).waitFor()
  assert.equal(await page.locator('html').getAttribute('lang'), 'zh-CN')
  const menuState = await desktop.evaluate(({ Menu }) => {
    const menu = Menu.getApplicationMenu()
    const file = menu?.items.find((item) => item.label === '文件')?.submenu
    const newChat = file?.items.find((item) => item.accelerator === 'CmdOrCtrl+N')?.label
    const edit = menu?.items.find((item) => item.label === '编辑')?.submenu
    const copy = edit?.items.find((item) => item.role === 'copy')?.label
    const view = menu?.items.find((item) => item.label === '视图')?.submenu
    const languages = view?.items.find((item) => item.label === '语言')?.submenu
    const checked = languages?.items.find((item) => item.checked)?.label
    languages?.items.find((item) => item.label === 'English')?.click()
    return { checked, copy, newChat }
  })
  assert.deepEqual(menuState, { checked: '简体中文', copy: '复制', newChat: '新建 Bot 对话' })
  const englishDialog = page.getByRole('dialog', { name: 'Add provider' })
  await englishDialog.getByText(/Enter an API key/).waitFor()
  assert.equal(await englishDialog.getByLabel('Provider name').inputValue(), '网关')
  assert.equal(await englishDialog.getByLabel('API protocol').inputValue(), 'openai-responses')
  await englishDialog.getByRole('button', { name: 'Cancel' }).click()
  await checkExtensions(page, f.home)
  await page.getByText('Use provider/model for each model ID.').waitFor()
  assert.equal(await page.getByLabel('Language', { exact: true }).inputValue(), 'en')
  assert.equal(await page.getByLabel('Default model').inputValue(), 'unsaved')
  await sendCommand('new-session')
  await page.waitForURL((url) => url.pathname === '/')
  await defaultBot.waitFor()
  await sendCommand('open-folder')
  await project.waitFor()
  await sendCommand('new-session')
  await defaultBot.waitFor()
  await page.getByLabel('Choose workspace').click()
  await page.getByLabel('New bot name').fill('小助手')
  await page.getByRole('button', { name: 'Use bot' }).click()

  const hiddenOnClose = await desktop.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    if (!win) return false
    win.close()
    return !win.isDestroyed() && !win.isVisible()
  })
  assert.equal(hiddenOnClose, true)

  const messages = '**/api/sessions/*/messages'
  let posts = 0
  await page.route(messages, (route) => {
    posts++
    return route.fulfill({ status: 202, json: { ok: true, queued: false } })
  })
  await message.fill('Start the session')
  const created = page.waitForResponse(
    (response) => response.status() === 201 && response.url().endsWith('/api/sessions'),
  )
  await message.press('Enter')
  const { session } = createdSessionSchema.parse(await (await created).json())
  assert.equal(session.bot, '小助手')
  assert.equal(session.cwd, join(f.home, 'bots', '小助手'))
  await page.waitForURL('**/s/*')
  await connected()
  await hasDraft('')
  await page.getByRole('heading', { name: 'Bot collections' }).waitFor()
  await page.getByRole('button', { name: '小助手, 1 session', expanded: true }).waitFor()
  assert.equal(posts, 1)
  const path = new URL(page.url()).pathname
  await message.fill('Unsent text')
  await page.reload()
  await connected()
  await hasDraft('Unsent text')
  for (const scenario of ['failure', 'newer draft', 'early return', 'success']) {
    const reply = Promise.withResolvers<void>()
    await page.route(
      messages,
      async (route) => {
        posts++
        await reply.promise
        if (scenario !== 'failure') return route.fulfill({ status: 202, json: { ok: true, queued: false } })
        return route.fulfill({ status: 503, json: { error: { code: 'internal', message: 'Try again.' } } })
      },
      { times: 1 },
    )
    const requested = page.waitForRequest(messages)
    const response = page.waitForResponse(messages)
    await message.press('Enter')
    await requested
    await page.locator('a.new-session').click()
    await page.getByLabel('Choose workspace').waitFor()
    await page.locator('.picker summary').getByText('Bots · 小助手').waitFor()
    await connected()
    await hasDraft('')
    const early = scenario === 'early return' || scenario === 'newer draft'
    if (!early) reply.resolve()
    await page.locator(`a[href="${path}"]`).click()
    await page.getByLabel('Context usage').waitFor()
    await connected()
    if (early) {
      if (scenario === 'newer draft') await message.fill('New text')
      reply.resolve()
    }
    await (await response).json()
    const expected = scenario === 'failure' ? 'Unsent text' : scenario === 'newer draft' ? 'New text' : ''
    await hasDraft(expected)
    assert.equal(await page.evaluate((id) => window.agentShell?.readDraft(id), session.id), expected || undefined)
    if (scenario === 'early return') await message.fill('Send before switching')
  }
  await message.fill('Unsent text')
  const origin = await page.evaluate(() => performance.timeOrigin)
  await page.getByRole('button', { name: 'Bot persona' }).click()
  const persona = page.getByRole('dialog', { name: 'Bot persona' })
  await persona.getByLabel('Role', { exact: true }).fill('语言导师')
  let newStreams = 0
  page.on('request', (request) => {
    if (new URL(request.url()).pathname.endsWith('/events')) newStreams++
  })
  await switchToChinese()
  const translated = page.getByRole('dialog', { name: '人格设定' })
  assert.equal(await translated.getByLabel('角色定位').inputValue(), '语言导师')
  await translated.getByLabel('表达风格').fill('简洁')
  await translated.getByRole('button', { name: '保存设定' }).click()
  await translated.waitFor({ state: 'hidden' })
  await page.getByLabel('上下文用量').waitFor()
  await page.getByRole('heading', { name: 'Bot 合集' }).waitFor()
  await page.getByRole('link', { name: '新建 Bot 对话' }).waitFor()
  await page.getByRole('button', { name: '管理项目 · work' }).click()
  await page.getByRole('dialog', { name: '管理项目' }).getByText('暂无已归档线程').waitFor()
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: '新建项目' }).click()
  await page.getByRole('dialog', { name: '新建项目' }).getByRole('button', { name: f.cwd, exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await page.getByRole('dialog', { name: '新建项目' }).waitFor({ state: 'hidden' })
  await page.getByRole('button', { name: '小助手，1 个会话', expanded: true }).waitFor()
  assert.equal(await page.getByRole('textbox', { name: '消息' }).inputValue(), 'Unsent text')
  assert.equal(await page.evaluate(() => performance.timeOrigin), origin)
  assert.equal(newStreams, 0)
  await page.reload()
  await connected('已连接')
  await hasDraft('Unsent text')
  await page.getByRole('button', { name: '人格设定' }).click()
  assert.equal(await translated.getByLabel('表达风格').inputValue(), '简洁')
  await translated.getByRole('button', { name: '取消' }).click()
  await translated.waitFor({ state: 'hidden' })
  const rawState = readFileSync(desktopStateFile, 'utf8')
  const parsedState = JSON.parse(rawState)
  assert.equal(parsedState.locale, 'zh-CN')
  assert.equal(parsedState.lastFolder, f.cwd)
  assert(parsedState.bounds?.width >= 760 && parsedState.bounds?.height >= 520)
  assert(!rawState.includes('Unsent text'))
  assert(!rawState.includes('语言导师'))
  assert(!rawState.includes('token'))
  console.log('Desktop launch, commands, close-to-hide, directory persistence and drafts passed. Checking version…')
  const loaded = await page.evaluate(() => performance.timeOrigin)
  const checkSession = async (label: string) => {
    assert.equal(new URL(page.url()).pathname, path, label)
    const state = await page.evaluate(
      async (id) => ({
        draft: await window.agentShell?.readDraft(id),
        textarea: document.querySelector('textarea')?.value,
      }),
      session.id,
    )
    assert.equal(state.draft, 'Unsent text', `${label}: ${JSON.stringify(state)}`)
    await hasDraft('Unsent text')
  }
  await checkSession('before version change')
  const probes = await desktop.evaluateHandle((_, session) => {
    const state = { checks: 0 }
    const original = globalThis.fetch
    // Simulate a version change during a running turn without involving a model.
    Object.assign(globalThis, {
      async fetch(url: string, options: RequestInit) {
        if (url.endsWith('/api/ping')) return Response.json({ ok: true, version: 'next' })
        if (new URL(url).pathname !== '/api/sessions') return original(url, options)
        const busy = ++state.checks === 1
        if (!busy) globalThis.fetch = original
        return Response.json({ sessions: [{ ...session, busy }] })
      },
    })
    return state
  }, session)
  await page.waitForFunction((time) => performance.timeOrigin !== time && !location.search, loaded, { timeout: 155000 })
  assert.equal(await probes.evaluate((state) => state.checks), 2)
  await probes.dispose()
  await connected('已连接')
  await checkSession('after version change')
  assert.equal(server().pid, first.pid)
  console.log('Version change deferred until idle. Waiting for two failed health checks…')
  process.kill(first.pid, 'SIGTERM')
  stopped = first.pid
  await page.getByText('正在重连', { exact: true }).waitFor()
  await page.waitForFunction((port) => location.port !== port && !location.search, String(first.port), {
    timeout: 155000,
  })
  await connected('已连接')
  await checkSession('after server recovery')
  assert.equal(posts, 5)
  assert(!page.url().includes('token'))
  const next = server()
  assert.notEqual(next.pid, first.pid)
  await desktop.close()
  closed = true
  const ping = await fetch(`http://127.0.0.1:${next.port}/api/ping`, { redirect: 'error' })
  assert.equal(pingSchema.parse(await ping.json()).version, next.version)
  const restarted = await launch()
  try {
    const home = await restarted.firstWindow({ timeout: 15000 })
    await home.getByText('已连接', { exact: true }).waitFor({ timeout: 8000 })
    assert.equal(await home.locator('html').getAttribute('lang'), 'zh-CN')
    await home.locator('.picker summary').getByText('Bots · Default').waitFor()
    await home.getByLabel('选择工作空间').click()
    await home.getByRole('button', { name: f.cwd, exact: true }).waitFor()
    await home.getByRole('button', { name: '小助手', exact: true }).click()
    await home.locator('.picker summary').getByText('Bots · 小助手').waitFor()
    await home.getByRole('link', { name: '设置' }).click()
    await home.waitForURL('**/settings')
    assert.equal(await home.getByLabel('语言', { exact: true }).inputValue(), 'zh-CN')
    const extensions = home.getByRole('region', { name: '扩展' })
    await extensions.getByRole('button', { name: '添加 MCP 服务', exact: true }).waitFor()
    const savedServer = extensions.getByRole('region', { name: 'demo' })
    await savedServer.getByText('stdio ·').waitFor()
    assert.equal(await savedServer.getAttribute('data-enabled'), 'true')
    assert(await savedServer.getByRole('checkbox', { name: '已启用' }).isChecked())
    await extensions.getByRole('region', { name: 'unit-tests' }).getByText('Review extension coverage').waitFor()
  } finally {
    await restarted.close()
  }
  console.log('Desktop recovery on a new port and server survival after window close passed.')
} finally {
  if (!closed) await desktop.close()
  if (existsSync(record)) {
    const { pid } = server()
    try {
      if (pid !== stopped) process.kill(pid, 'SIGTERM')
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ESRCH'))
        console.warn('Could not stop test server.', error)
    }
  }
}
