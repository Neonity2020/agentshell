import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { _electron } from 'playwright'
import { readPrivateJson } from '../../src/server/fs'
import { serverIdentity } from '../../src/server/ready'
import { createdSessionSchema, pingSchema } from '../../src/shared/protocol'
import { fixture } from '../agent/fixture'

using f = fixture()
const record = join(f.home, 'server.json')
const server = () => serverIdentity.parse(readPrivateJson(record))
const desktop = await _electron.launch({
  args: ['desktop/main.js', `--user-data-dir=${join(f.root, 'electron')}`],
  env: {
    PATH: process.env.PATH ?? '',
    HOME: f.root,
    AGENTSHELL_HOME: f.home,
    AGENTSHELL_STATIC_DIR: resolve('dist'),
    AGENTSHELL_PORT: '0',
  },
})
let stopped: number | undefined
let closed = false
try {
  const page = await desktop.firstWindow({ timeout: 15000 })
  page.setDefaultTimeout(8000)
  const connected = () => page.getByText('Connected', { exact: true }).waitFor()
  const message = page.getByRole('textbox', { name: 'Message' })
  const hasDraft = (text: string) =>
    page.waitForFunction((value) => document.querySelector('textarea')?.value === value, text)
  await connected()
  assert(!page.url().includes('token'))
  assert.equal(await page.evaluate(() => window.agentShell?.platform), process.platform)
  assert(await page.evaluate(() => !('require' in window) && !('process' in window)))
  const first = server()
  await desktop.evaluate(({ BrowserWindow, dialog }, path) => {
    const win = BrowserWindow.getAllWindows()[0]
    win?.webContents.setBackgroundThrottling(false)
    win?.hide()
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
  }, f.cwd)
  await page.getByLabel('Choose project').click()
  await page.getByRole('button', { name: 'Browse folders…' }).click()
  await page.getByTitle(f.cwd, { exact: true }).waitFor()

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
  assert.equal(session.cwd, f.cwd)
  await page.waitForURL('**/s/*')
  await connected()
  await hasDraft('')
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
    await page.getByLabel('Choose project').waitFor()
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
  console.log('Desktop launch, directory selection and per-session drafts passed. Checking version changes…')
  const loaded = await page.evaluate(() => performance.timeOrigin)
  const checkSession = async () => {
    assert.equal(new URL(page.url()).pathname, path)
    assert(await page.evaluate(async (id) => (await window.agentShell?.readDraft(id)) === 'Unsent text', session.id))
    await hasDraft('Unsent text')
  }
  await checkSession()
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
  await connected()
  await checkSession()
  assert.equal(server().pid, first.pid)
  console.log('Version change deferred until idle. Waiting for two failed health checks…')
  process.kill(first.pid, 'SIGTERM')
  stopped = first.pid
  await page.getByText('Reconnecting', { exact: true }).waitFor()
  await page.waitForFunction((port) => location.port !== port && !location.search, String(first.port), {
    timeout: 155000,
  })
  await connected()
  await checkSession()
  assert.equal(posts, 5)
  assert(!page.url().includes('token'))
  const next = server()
  assert.notEqual(next.pid, first.pid)
  await desktop.close()
  closed = true
  const ping = await fetch(`http://127.0.0.1:${next.port}/api/ping`, { redirect: 'error' })
  assert.equal(pingSchema.parse(await ping.json()).version, next.version)
  console.log('Desktop recovery on a new port and server survival after window close passed.')
} finally {
  if (!closed) await desktop.close()
  if (existsSync(record)) {
    const { pid } = server()
    if (pid !== stopped) process.kill(pid, 'SIGTERM')
  }
}
