import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { chromium } from 'playwright'
import { createApp } from '../../src/server/app'
import { fixture } from '../agent/fixture'
import { checkCollections } from './collections'
import { checkExtensions } from './extensions'
import { checkMagpie, checkMagpieRoute } from './magpie'
import { checkProjects } from './projects'
import { checkProviderSetup } from './providers'
import { checkWebSearch } from './web-search'

delete process.env.TAVILY_API_KEY
delete process.env.EXA_API_KEY
const write = (path: string) => ({ name: 'write', input: { path, content: 'Hello from AgentShell!\n' } })
const finishStep = Promise.withResolvers<void>()
const finishScroll = Promise.withResolvers<void>()
const finishReduced = Promise.withResolvers<void>()
const finishFollowUp = Promise.withResolvers<void>()
const paragraphs = Array.from({ length: 75 }, (_, i) => `Paragraph ${i} · 文字 🌈`).join('\n\n')
const gif = 'R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=='
using f = fixture([
  {
    text: 'I’ll add a **greeting** to the project.',
    reasoning: 'Check the request.',
    wait: finishStep.promise,
    toolCalls: [write('hello.txt')],
  },
  { text: 'Created [hello.txt](./hello.txt).\n\n```ts\nconst message = "Hello";\n```' },
  { toolCalls: [write('denied.txt')] },
  { text: 'Skipped the write.' },
  { toolCalls: [write('stopped.txt')] },
  { text: 'Back online.' },
  { text: 'Fresh session.' },
  { text: 'Ready to summarize.', usage: { inputTokens: 810, outputTokens: 1 } },
  { text: 'Old instructions summarized privately.' },
  { text: 'Kept the recent history.', usage: { inputTokens: 240, outputTokens: 5 } },
  { toolCalls: [{ name: 'read', input: { path: 'long.txt' } }] },
  { text: 'Read long.txt.' },
  {
    text: paragraphs,
    wait: finishScroll.promise,
    usage: { inputTokens: 20, outputTokens: 30 },
    events: [
      { type: 'text_delta', text: '\n\nA final line.' },
      { type: 'done', stopReason: 'end_turn' },
    ],
  },
  { text: paragraphs, wait: finishReduced.promise },
  { text: 'Image received.' },
  { text: 'Project thread ready.' },
  { toolCalls: [write('shared.txt')] },
  { text: 'Saved in Atlas.' },
  { toolCalls: [{ name: 'read', input: { path: 'shared.txt' } }] },
  { text: 'Found in Atlas.' },
  { text: 'Checked again.', wait: finishFollowUp.promise },
])
const alternate = 'alternate-with-a-long-model-identifier'
const models = [
  { provider: 'fake', id: alternate, contextWindow: 100000 },
  ...Array.from({ length: 12 }, (_, i) => ({ provider: 'fake', id: `extra-${i}` })),
]
writeFileSync(join(f.home, 'config.json'), JSON.stringify({ approvalMode: 'ask', defaultModel: f.input.model, models }))
const longLine = 'abcdef'.repeat(5500)
writeFileSync(join(f.cwd, 'long.txt'), longLine)
writeFileSync(join(f.cwd, 'safe & readable.html'), '<script>throw new Error("unexpected execution")</script>')
writeFileSync(join(f.cwd, 'image.gif'), Buffer.from(gif, 'base64'))
const token = crypto.randomUUID()

function serve(port: number) {
  const app = createApp({
    home: f.home,
    provider: f.provider,
    token,
    version: 'test',
    extraOrigins: [],
    staticDir: resolve('dist'),
  })
  const server = Bun.serve({ hostname: '127.0.0.1', port, idleTimeout: 60, fetch: app.fetch })
  assert(server.port)
  app.setPort(server.port)
  return {
    port: server.port,
    async close() {
      await server.stop(true)
      await app.close()
    },
  }
}

const browser = await chromium.launch()
let api = serve(0)
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 820 } })
  page.setDefaultTimeout(6000)
  let errors = 0
  page.on('pageerror', () => errors++)
  const message = page.getByRole('textbox', { name: 'Message' })
  const modelPicker = page
    .getByRole('group', { name: 'Message composer' })
    .getByRole('button', { name: 'Switch model' })
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const log = page.getByRole('log')
  const connected = () => page.getByText('Connected', { exact: true }).waitFor()
  async function sendFile(action: 'paste' | 'drop', type = 'image/gif') {
    await message.evaluate(
      (el, { action, type, gif }) => {
        const files = new DataTransfer()
        const bytes = Uint8Array.from(atob(gif), (c) => c.charCodeAt(0))
        files.items.add(new File([bytes], 'test.gif', { type }))
        const event =
          action === 'paste'
            ? new ClipboardEvent(action, { clipboardData: files, bubbles: true, cancelable: true })
            : new DragEvent(action, { dataTransfer: files, bubbles: true, cancelable: true })
        el.dispatchEvent(event)
      },
      { action, type, gif },
    )
  }
  const origin = `http://127.0.0.1:${api.port}`
  await page.goto(`${origin}/?token=${token}`).catch(() => {
    throw new Error('Could not load the application.')
  })
  await connected()
  assert(!page.url().includes('token'))
  assert(await page.locator('.welcome h1').isVisible())
  assert(await message.isEditable())
  const fits = () =>
    page.evaluate(() =>
      Array.from(
        document.querySelectorAll(
          'main, .sidebar, .topbar, .welcome, .transcript, .dock, .composer-bar, .settings-form, .panel-scroll',
        ),
      ).every((el) => {
        // The sidebar's drag handle straddles its right edge.
        const handle = el.querySelector(':scope > .sidebar-resizer')
        return el.scrollWidth <= el.clientWidth + (handle?.clientWidth ?? 0) / 2
      }),
    )
  assert(await fits())
  assert.equal(await page.locator('.sidebar select').count(), 0)
  await page.getByRole('link', { name: 'Settings' }).click()
  await page.waitForURL('**/settings')
  await connected()
  assert(await fits())
  assert.equal(await page.getByLabel('Language', { exact: true }).count(), 0)
  const theme = page.getByLabel('Theme', { exact: true })
  const activeTheme = () => page.locator('html').getAttribute('data-theme')
  assert.equal(await activeTheme(), 'dark')
  await theme.focus()
  assert.deepEqual(
    await theme.evaluate((el) => {
      const style = getComputedStyle(el)
      return { outlineStyle: style.outlineStyle, appearance: style.appearance }
    }),
    { outlineStyle: 'none', appearance: 'base-select' },
  )
  await checkProviderSetup(page, f.home)
  await checkWebSearch(page)
  await checkMagpie(page, f.home)
  await checkExtensions(page, f.home)
  await theme.selectOption('light')
  await page.reload()
  await connected()
  await page.getByRole('region', { name: 'Extensions' }).getByRole('region', { name: 'demo' }).waitFor()
  await page.getByRole('region', { name: 'Extensions' }).getByRole('region', { name: 'unit-tests' }).waitFor()
  assert.equal(await activeTheme(), 'light')
  assert.equal(await theme.inputValue(), 'light')
  await theme.selectOption('system')
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.locator('html[data-theme="dark"]').waitFor()
  await page.emulateMedia({ colorScheme: 'light' })
  await page.locator('html[data-theme="light"]').waitFor()
  await theme.selectOption('dark')
  await page.getByRole('link', { name: 'New bot chat' }).click()
  await page.waitForURL((url) => url.pathname === '/')
  await page.locator('.welcome h1').waitFor()
  await button('Keyboard shortcuts').click()
  await page.getByRole('dialog').getByText('Shift + Enter').waitFor()
  await page.keyboard.press('Escape')
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  await sendFile('paste', 'image/svg+xml')
  await page.getByText(/Use PNG/).waitFor()
  await sendFile('drop')
  await button('Remove image 1').click()
  assert(await message.evaluate((el) => el === document.activeElement))
  await button('Toggle sidebar').click()
  await page.setViewportSize({ width: 560, height: 680 })
  assert(await fits())
  const picker = page.getByLabel('Choose workspace')
  assert.equal(await picker.innerText(), 'Bots · Default')
  await page.setViewportSize({ width: 1280, height: 820 })
  await button('Toggle sidebar').click()
  const project = page.getByRole('dialog', { name: 'New project' })
  const path = project.getByLabel('Project path')
  await message.fill('Unsent draft')
  await button('New project').click()
  await path.fill(f.cwd)
  await page.keyboard.press('Escape')
  await project.waitFor({ state: 'hidden' })
  assert.equal(await picker.innerText(), 'Bots · Default')
  assert.equal(await message.inputValue(), 'Unsent draft')
  await button('New project').click()
  await path.fill(f.cwd)
  await project.getByRole('button', { name: 'Use path' }).click()
  await project.waitFor({ state: 'hidden' })
  assert.equal(await picker.getAttribute('title'), f.cwd)
  assert(await message.evaluate((el) => el === document.activeElement))
  assert.equal(await page.locator('.session').count(), 0)
  await button('Explore codebase').click()
  assert.match(await message.inputValue(), /organized/)
  const subscribe = Promise.withResolvers<void>()
  const eventsRequested = page.waitForRequest('**/events?*')
  await page.route(
    '**/events?*',
    async (route) => {
      await subscribe.promise
      await route.continue()
    },
    { times: 1 },
  )
  let sent = 0
  await page.route(
    '**/messages',
    (route) => {
      sent++
      return route.fulfill({ status: 400, json: { error: { code: 'bad_request', message: 'Please try again.' } } })
    },
    { times: 1 },
  )
  await message.fill('Create a greeting file.')
  await message.press('Shift+Enter')
  await message.pressSequentially('Use hello.txt.')
  await message.press('Enter')
  await eventsRequested
  assert(await message.isDisabled())
  assert.equal(sent, 0)
  subscribe.resolve()
  await page.getByText('Please try again.').waitFor()
  await page.locator('.session a[aria-current="page"]').waitFor()
  assert.equal(sent, 1)
  assert.equal(await message.inputValue(), 'Create a greeting file.\nUse hello.txt.')
  await button('Dismiss').click()
  await button('Send').click()
  await log.getByText('greeting', { exact: true }).waitFor()
  assert(await message.evaluate((el) => el === document.activeElement))
  assert.equal(await log.locator('.reasoning[open]').count(), 0)
  await log.getByText(/Thinking ·/).click()
  await log.getByText('Check the request.').waitFor()
  assert.equal(await log.locator('.cursor').count(), 1)
  finishStep.resolve()
  await log.getByText('Running… write hello.txt').waitFor()
  await button('Allow').waitFor()
  assert.equal(await page.locator('.topbar').getByRole('button', { name: 'Switch model' }).count(), 0)
  assert(await modelPicker.isDisabled())
  await page.setViewportSize({ width: 860, height: 620 })
  assert(await fits())
  await page.setViewportSize({ width: 1280, height: 820 })
  assert.equal(await page.locator('.composer-bar > span').first().getAttribute('title'), f.cwd)
  assert.equal(f.provider.requests.length, 1)
  assert.equal(await log.locator('.user-message').textContent(), 'Create a greeting file.\nUse hello.txt.')
  assert(!existsSync(join(f.cwd, 'hello.txt')))
  await page.reload()
  await connected()
  await button('Allow').click()
  await log.getByText('Ran 1 command').waitFor()
  await log.getByText(/Completed in/).waitFor()
  await log.locator('pre code span').first().waitFor()
  await log.getByText('Ran 1 command').click()
  await log.getByText(/Wrote .* bytes to hello.txt/).waitFor()
  await button('Wrap').click()
  assert.equal(await button('Wrap').getAttribute('aria-pressed'), 'true')
  assert.equal(readFileSync(join(f.cwd, 'hello.txt'), 'utf8'), 'Hello from AgentShell!\n')
  assert.equal(f.provider.requests.length, 2)
  const panel = page.getByRole('complementary', { name: 'Workspace' })
  await button('Toggle changes').click()
  await panel.getByText('hello.txt', { exact: true }).click()
  await panel.locator('.diff').getByText('+Hello from AgentShell!', { exact: true }).waitFor()
  await panel.getByRole('button', { name: 'Split' }).click()
  await panel.getByRole('button', { name: 'Wrap' }).click()
  await panel.locator('.diff.split.wrap .pair > .added').waitFor()
  assert.equal(await panel.locator('.diff.split.wrap .pair > .added').textContent(), '+Hello from AgentShell!\n')
  await page.setViewportSize({ width: 860, height: 620 })
  assert(await fits())
  await page.setViewportSize({ width: 1280, height: 820 })
  assert(await fits())
  await button('Preview file').click()
  await panel.getByText('Hello from AgentShell!', { exact: true }).waitFor()
  await button('Close workspace').click()
  await log.getByRole('button', { name: 'hello.txt', exact: true }).click()
  await panel.getByText('Hello from AgentShell!', { exact: true }).waitFor()
  const filePath = panel.getByLabel('File path')
  await filePath.fill('safe & readable.html')
  await button('Preview').click()
  await panel.getByText(/<script>throw/).waitFor()
  assert.equal(await panel.locator('script').count(), 0)
  const nativePage = page.context().waitForEvent('page')
  await button('Open original').click()
  const original = await nativePage
  await original.waitForLoadState()
  assert(
    await original.evaluate(
      () => document.contentType === 'text/plain' && document.body.textContent?.includes('<script>'),
    ),
  )
  assert(new URL(original.url()).searchParams.has('ticket'))
  await original.close()
  await filePath.fill('image.gif')
  await filePath.press('Enter')
  const image = panel.getByRole('img', { name: 'image.gif' })
  await image.waitFor()
  assert(
    await image.evaluate(async (el) => {
      if (!(el instanceof HTMLImageElement)) return false
      await el.decode()
      return el.src.startsWith('blob:') && el.naturalWidth === 1
    }),
  )
  await button('Changes').click()
  page.once('dialog', (dialog) => dialog.dismiss())
  await button('Undo').click()
  assert(existsSync(join(f.cwd, 'hello.txt')))
  page.once('dialog', (dialog) => dialog.accept())
  await button('Undo').click()
  await panel.getByText(/No changes since/).waitFor()
  assert(!existsSync(join(f.cwd, 'hello.txt')))
  const modelList = page.getByRole('listbox', { name: 'Switch model' })
  const modelInput = page.getByRole('combobox', { name: 'Session model' })
  await modelPicker.click()
  await modelList.getByRole('option', { name: 'fake/scripted', selected: true }).waitFor()
  assert.equal(await page.getByRole('dialog').count(), 0)
  assert(await modelInput.evaluate((input) => document.activeElement === input))
  await page.keyboard.press('ArrowDown')
  const otherModel = modelList.getByRole('option', { name: `fake/${alternate}` })
  assert.equal(await modelInput.getAttribute('aria-activedescendant'), await otherModel.getAttribute('id'))
  await page.keyboard.press('Escape')
  await modelList.waitFor({ state: 'hidden' })
  assert(await panel.isVisible())
  await page.keyboard.press('Escape')
  await panel.waitFor({ state: 'hidden' })
  await message.fill('Unsent draft')
  await modelPicker.click()
  await modelInput.drop({ files: join(f.cwd, 'image.gif') })
  await page.route(
    '**/model',
    (route) => route.fulfill({ status: 409, json: { error: { code: 'conflict', message: 'Model unavailable.' } } }),
    { times: 1 },
  )
  await modelInput.fill('fake/script')
  const switching = page.waitForRequest('**/model')
  await modelInput.press('Enter')
  assert.deepEqual((await switching).postDataJSON(), { model: { provider: 'fake', id: 'script' } })
  await page.getByText('Model unavailable.').waitFor()
  assert.equal(await modelPicker.getAttribute('title'), 'fake/scripted')
  await modelInput.fill('ALTERNATE')
  assert.equal(await modelList.getByRole('option').count(), 1)
  await otherModel.click()
  await modelList.waitFor({ state: 'hidden' })
  await modelPicker.getByText(alternate).waitFor()
  assert.equal(await message.inputValue(), 'Unsent draft')
  assert.equal(await page.locator('.composer .attachment').count(), 0)
  await page.setViewportSize({ width: 560, height: 680 })
  assert(await fits())
  const modelBox = await modelPicker.boundingBox()
  const sendBox = await button('Send').boundingBox()
  assert(modelBox && sendBox && modelBox.x + modelBox.width <= sendBox.x)
  assert(Math.abs(modelBox.y + modelBox.height / 2 - (sendBox.y + sendBox.height / 2)) < 1)
  await modelPicker.click()
  await modelList.getByRole('option', { name: `fake/${alternate}`, selected: true }).waitFor()
  const menuBox = await page.locator('.model-popover').boundingBox()
  assert(menuBox && menuBox.y >= 0 && menuBox.y + menuBox.height <= modelBox.y)
  assert(menuBox.x >= 0 && menuBox.x + menuBox.width <= 560)
  assert(await modelList.evaluate((list) => list.scrollHeight > list.clientHeight))
  await modelInput.press('ArrowUp')
  await page.waitForFunction(() => {
    const list = document.querySelector('.model-popover [role="listbox"]')
    return list && list.scrollTop > 0 && list.lastElementChild?.getAttribute('data-active') === 'true'
  })
  await page.locator('.topbar strong').click()
  await modelList.waitFor({ state: 'hidden' })
  await page.setViewportSize({ width: 1280, height: 820 })
  await page.reload()
  await connected()
  assert.equal(await log.locator('.user-message').count(), 1)
  assert.equal(await modelPicker.getAttribute('title'), `fake/${alternate}`)
  await checkMagpieRoute(page)
  await message.fill('Try another file')
  await button('Send').click()
  await page.getByLabel('Always allow this tool in this session').check()
  await button('Deny').click()
  await log.getByText('Skipped the write.').waitFor()
  assert(!existsSync(join(f.cwd, 'denied.txt')))
  await message.fill('Wait for me')
  await message.press('Enter')
  await button('Allow').waitFor()
  await message.fill('Later')
  await sendFile('paste')
  await message.press('ControlOrMeta+Enter')
  await page.getByText('Follow-up', { exact: true }).waitFor()
  await message.fill('Now')
  await message.press('Enter')
  await page.getByText('Steer', { exact: true }).waitFor()
  await button('Remove Now').click()
  await button('Remove Now').waitFor({ state: 'hidden' })
  const acknowledge = Promise.withResolvers<void>()
  await page.route(
    '**/messages',
    async (route) => {
      const response = await route.fetch()
      await acknowledge.promise
      await route.fulfill({ response })
    },
    { times: 1 },
  )
  await message.fill('One more')
  await message.press('Enter')
  await button('Remove One more').waitFor()
  await button('Stop').click()
  await log.getByText(/Interrupted in/).waitFor()
  acknowledge.resolve()
  await page.locator('textarea:not([readonly])').waitFor()
  assert.equal(await message.inputValue(), 'Later\nOne more')
  await button('Remove image 1').locator('img').waitFor()
  assert(!existsSync(join(f.cwd, 'stopped.txt')))

  await api.close()
  await page.getByText(/Connection interrupted/).waitFor()
  // Exercise the production entry point and a stale lock without ever asking it to call a model.
  const production = Bun.spawn([process.execPath, resolve('src/server/main.ts')], {
    cwd: f.cwd,
    env: {
      PATH: process.env.PATH,
      AGENTSHELL_HOME: f.home,
      AGENTSHELL_TOKEN: token,
      AGENTSHELL_PORT: String(api.port),
    },
    stdout: 'ignore',
    stderr: 'inherit',
  })
  try {
    await connected()
    assert.equal(await log.locator('.user-message').count(), 3)
    assert.equal(await message.inputValue(), 'Later\nOne more')
  } finally {
    production.kill('SIGKILL')
    await production.exited
  }
  await page.getByText(/Connection interrupted/).waitFor()
  api = serve(api.port)
  await connected()
  assert.equal(await log.locator('.user-message').count(), 3)
  assert.equal(await message.inputValue(), 'Later\nOne more')
  await message.press('Enter')
  await log.getByText('Back online.').waitFor()
  await log.getByRole('img', { name: 'Image 1' }).waitFor()
  assert.equal(await page.locator('.jump').count(), 0)
  assert(f.provider.requests[5]?.messages.at(-1)?.parts.some((part) => part.type === 'image'))
  assert.equal(await log.locator('.user-message').count(), 4)
  assert.equal(f.provider.requests.length, 6)
  await button('New project').click()
  await project.getByRole('button', { name: f.cwd, exact: true }).click()
  assert.equal(await picker.getAttribute('title'), f.cwd)
  await page.getByRole('link', { name: /Create a greeting file/ }).click()
  await connected()
  assert.equal(await log.locator('.user-message').count(), 4)
  await button(`New session · ${f.cwd}`).click()
  assert.equal(await picker.getAttribute('title'), f.cwd)
  await message.fill('Start a separate session')
  await message.press('Enter')
  await log.getByText('Fresh session.').waitFor()
  assert.equal(await page.locator('.composer-bar > span').first().getAttribute('title'), f.cwd)
  assert.equal(await log.locator('.user-message').count(), 1)
  assert.equal(f.provider.requests.length, 7)
  await page.getByRole('link', { name: 'Settings' }).click()
  await page.getByLabel('Default model').fill('fake/future')
  await page.getByLabel('Tool approval').selectOption('auto')
  await page.getByLabel('Default window (tokens)').fill('1000')
  await page.getByLabel('Compaction threshold').fill('0.8')
  await page.getByLabel('Summary model (optional)').fill('fake/small')
  await button('Save settings').click()
  await page.getByText('Settings saved').waitFor()
  await page.reload()
  await connected()
  assert.equal(await page.getByLabel('Default model').inputValue(), 'fake/future')
  assert.equal(await page.getByLabel('Tool approval').inputValue(), 'auto')
  assert.equal(await page.getByLabel('Compaction threshold').inputValue(), '0.8')
  await page.getByRole('link', { name: 'Start a separate session' }).click()
  await connected()
  assert.equal(await modelPicker.getAttribute('title'), 'fake/scripted')
  await message.fill('Use more context')
  await message.press('Enter')
  await log.getByText('Ready to summarize.').waitFor()
  const meter = page.getByRole('progressbar', { name: 'Context usage' })
  await page.locator('progress[max="1000"][value="811"]').waitFor()
  await log
    .getByText(/Completed in/)
    .nth(1)
    .waitFor()
  await message.fill('Summarize now')
  await message.press('Enter')
  await log.getByText('Kept the recent history.').waitFor()
  await page.locator('.context-flash').waitFor()
  await log.getByText(/Context compacted/).waitFor()
  assert(!(await log.textContent())?.includes('Old instructions summarized privately.'))
  await page.locator('progress[value="245"]').waitFor()
  await page.reload()
  await connected()
  await log.getByText(/Context compacted/).waitFor()
  assert.equal(await page.locator('.context-flash').count(), 0)
  assert.equal(await meter.getAttribute('value'), '245')
  await page.getByRole('link', { name: 'New bot chat' }).click()
  await page.getByLabel('Choose workspace').click()
  await button(f.cwd).click()
  await message.fill('Show the long file')
  await message.press('Enter')
  await log.getByText('Read long.txt.').waitFor()
  assert.equal(await modelPicker.getAttribute('title'), 'fake/future')
  await log.getByText('Ran 1 command').click()
  await button('View full output').click()
  const contents = panel.locator('pre')
  await contents.waitFor()
  assert.equal(await contents.textContent(), `     1\t${longLine}`)
  await page.setViewportSize({ width: 860, height: 620 })
  assert(await fits())
  await button('Close workspace').click()
  await page.reload()
  await connected()
  await log.getByText('Ran 1 command').click()
  await button('View full output').click()
  await contents.waitFor()
  assert.equal(await contents.textContent(), `     1\t${longLine}`)
  await button('Close workspace').click()
  await page.setViewportSize({ width: 1280, height: 820 })
  await page.getByRole('link', { name: 'New bot chat' }).click()
  await page.getByLabel('Choose workspace').click()
  await button(f.cwd).click()
  const title = `Check scrolling ${'🌈'.repeat(44)}`
  await sendFile('paste')
  await message.fill(`${title} ignored in title`)
  await message.press('Enter')
  await log.getByText('Paragraph 0 · 文字 🌈', { exact: true }).waitFor()
  const answer = log.locator('.assistant').first()
  assert((await answer.locator('p').count()) < 75)
  assert.equal(await page.locator('.topbar strong').textContent(), title)
  await answer
    .locator('p')
    .first()
    .evaluate((el) => window.getSelection()?.selectAllChildren(el))
  await log.getByText('Paragraph 74 · 文字 🌈').waitFor({ timeout: 1500 })
  await page.evaluate(() => window.getSelection()?.removeAllRanges())
  const bottom = () =>
    page.waitForFunction(() => {
      const el = document.querySelector('.transcript')
      return el && el.scrollTop > 0 && el.scrollHeight - el.scrollTop - el.clientHeight < 2
    })
  await bottom()
  await page.reload()
  await connected()
  assert.equal(await answer.locator('p').count(), 75)
  await bottom()
  await log.hover()
  await page.mouse.wheel(0, -350)
  const jump = button('↓ New content')
  await jump.waitFor()
  await page.waitForFunction(() => {
    const el = document.querySelector('.transcript')
    return el && el.scrollHeight - el.scrollTop - el.clientHeight > 150
  })
  const reading = await log.evaluate((el) => el.scrollTop)
  finishScroll.resolve()
  await log.getByText('A final line.').waitFor()
  await log.getByText(/Completed in/).waitFor()
  assert.equal(await log.evaluate((el) => el.scrollTop), reading)
  await page.reload()
  await connected()
  await jump.waitFor()
  assert.equal(await log.evaluate((el) => el.scrollTop), reading)
  assert.equal(await answer.locator('p').count(), 76)
  await jump.click()
  await bottom()
  await log.focus()
  assert.equal(await log.evaluate((el) => getComputedStyle(el).outlineStyle), 'none')
  await log.press('Home')
  await jump.waitFor()
  await page.waitForFunction(() => document.querySelector('.transcript')?.scrollTop === 0)
  await log.locator('.thumbnail img').waitFor()
  await log.press('End')
  await jump.waitFor({ state: 'hidden' })
  await bottom()
  await log.locator('.thumbnail img').waitFor({ state: 'detached' })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await message.fill('Reduce motion')
  await message.press('Enter')
  await log.locator('.assistant').nth(1).getByText('Paragraph 74 · 文字 🌈').waitFor({ timeout: 1500 })
  await bottom()
  await button('Toggle changes').click()
  await page.keyboard.press('ControlOrMeta+k')
  const search = page.getByRole('searchbox')
  await search.waitFor()
  assert(await search.evaluate((el) => el === document.activeElement))
  await page.keyboard.press('Escape')
  await search.waitFor({ state: 'hidden' })
  assert(await panel.isVisible())
  await page.keyboard.press('Escape')
  await panel.waitFor({ state: 'hidden' })
  assert(await button('Stop').isVisible())
  await page.keyboard.press('Escape')
  await log.getByText(/Interrupted in/).waitFor()
  finishReduced.resolve()
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.getByRole('link', { name: 'New bot chat' }).click()
  await page.getByLabel('Choose workspace').click()
  await button(f.cwd).click()
  await sendFile('drop')
  await message.press('Enter')
  await log.getByText('Image received.').waitFor()
  await page.reload()
  await connected()
  const thumbnail = log.getByRole('img', { name: 'Image 1' })
  await thumbnail.waitFor()
  assert(
    await thumbnail.evaluate(async (el) => {
      if (!(el instanceof HTMLImageElement)) return false
      await el.decode()
      return el.src.startsWith('blob:') && el.naturalWidth === 1
    }),
  )
  await button('Toggle sidebar').click()
  assert.equal(await button('Toggle sidebar').getAttribute('aria-expanded'), 'false')
  await page.keyboard.press('ControlOrMeta+k')
  await search.fill('CHECK SCROLLING')
  assert.equal(await page.getByRole('dialog').getByRole('link').count(), 1)
  await search.press('Enter')
  await log.getByText('A final line.').waitFor()
  assert.equal(await button('Toggle sidebar').getAttribute('aria-expanded'), 'false')
  await button('Toggle sidebar').click()
  assert.equal(await button('Toggle sidebar').getAttribute('aria-expanded'), 'true')
  assert.equal(await page.locator('.session').count(), 5)
  assert.equal(await page.locator('[aria-label="Delete Show the long file"]').count(), 1)
  const current = page.url()
  const other = button('Delete Show the long file')
  page.once('dialog', (dialog) => dialog.dismiss())
  await other.click()
  assert(await other.isVisible())
  page.once('dialog', (dialog) => dialog.accept())
  await other.click()
  await other.waitFor({ state: 'hidden' })
  assert.equal(page.url(), current)
  page.once('dialog', (dialog) => dialog.accept())
  await button(`Delete ${title}`).click()
  await page.locator('.welcome').waitFor()
  const id = new URL(current).pathname.split('/').at(-1)
  assert(id && existsSync(join(f.home, 'trash', id)))
  assert(!existsSync(join(f.home, 'sessions', id)))
  await checkProjects(page, f)
  await checkCollections(page, f, finishFollowUp.resolve)
  assert.equal(errors, 0)
  console.log('Browser smoke passed for chat, reconnect, settings, diffs, images, project threads and bot collections.')
} finally {
  finishFollowUp.resolve()
  await browser.close()
  await api.close()
}
