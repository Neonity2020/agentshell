import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { Page } from 'playwright'
import { SessionStore } from '../../src/server/store'
import type { fixture } from '../agent/fixture'

export async function checkCollections(page: Page, f: ReturnType<typeof fixture>, finishFollowUp: () => void) {
  const picker = page.getByLabel('Choose workspace')
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const message = page.getByRole('textbox', { name: 'Message' })
  const log = page.getByRole('log')
  await picker.click()
  const name = page.getByLabel('New bot name')
  await name.fill('../invalid')
  await button('Use bot').click()
  await page.getByText(/Start with a letter/).waitFor()
  await name.fill('Atlas')
  await button('Use bot').click()
  await button(`New session · ${f.cwd}`).click()
  assert.equal(await picker.getAttribute('title'), f.cwd)
  assert.equal(await button('Bot persona').count(), 0)
  await picker.click()
  await button('Atlas').click()
  assert.equal(await picker.innerText(), 'Bots · Atlas')
  assert(!existsSync(join(f.home, 'bots', 'Atlas')))
  await button(`New session · ${f.cwd}`).click()
  await page.getByRole('link', { name: 'New bot chat' }).click()
  assert.equal(await picker.innerText(), 'Bots · Atlas')
  assert(await message.evaluate((el) => el === document.activeElement))
  await message.fill('Save a file')
  const edit = button('Bot persona')
  const dialog = page.getByRole('dialog', { name: 'Bot persona' })
  const role = dialog.getByLabel('Role', { exact: true })
  const failOnce = () =>
    page.route(
      '**/api/settings?bot=Atlas',
      (route) => route.fulfill({ status: 409, json: { error: { code: 'conflict', message: 'Persona unavailable.' } } }),
      { times: 1 },
    )
  await failOnce()
  await edit.click()
  await dialog.getByText('Atlas', { exact: true }).waitFor()
  await dialog.getByRole('alert').waitFor()
  await button('Retry').click()
  await role.and(page.locator(':focus')).waitFor()
  await role.drop({ files: join(f.cwd, 'image.gif') })
  await button('Use example').click()
  assert(await role.inputValue())
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  assert(!existsSync(join(f.home, 'bots', 'Atlas')))
  assert.equal(await message.inputValue(), 'Save a file')
  assert.equal(await page.locator('.composer .attachment').count(), 0)
  await edit.click()
  assert.equal(await role.inputValue(), '')
  await role.fill('Technical editor')
  await dialog.getByLabel('Communication style').fill('Plain English')
  await dialog.getByLabel('Working preferences').fill('Start with a summary.\nGive an example.')
  await failOnce()
  await button('Save persona').click()
  await dialog.getByRole('alert').waitFor()
  assert.equal(await role.inputValue(), 'Technical editor')
  await button('Save persona').click()
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(await message.inputValue(), 'Save a file')
  assert(existsSync(join(f.home, 'bots', 'Atlas')))
  await message.press('Enter')
  await log.getByText('Saved in Atlas.').waitFor()
  assert(f.provider.requests.at(-1)?.system.includes('Technical editor'))
  assert(f.provider.requests.at(-1)?.system.includes('Start with a summary.\nGive an example.'))
  const workspace = join(f.home, 'bots', 'Atlas')
  assert(existsSync(join(workspace, 'shared.txt')) && !existsSync(join(f.cwd, 'shared.txt')))
  await page.reload()
  await page.getByText('Connected', { exact: true }).waitFor()
  await page.locator('a.new-session').click()
  assert.equal(await picker.innerText(), 'Bots · Atlas')
  await picker.click()
  assert.equal(await button(workspace).count(), 0)
  await button('Default').click()
  await edit.click()
  assert.equal(await role.inputValue(), '')
  await button('Cancel').click()
  await dialog.waitFor({ state: 'hidden' })
  await picker.click()
  await button('Atlas').click()
  await message.fill('Read the saved file')
  await message.press('Enter')
  await log.getByText('Found in Atlas.').waitFor()
  assert(f.provider.requests.at(-1)?.system.includes('Plain English'))
  await edit.click()
  assert.equal(await role.inputValue(), 'Technical editor')
  await button('Clear fields').click()
  await button('Save persona').click()
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(await log.locator('.user-message').count(), 1)
  const result = f.provider.requests.at(-1)?.messages.at(-1)?.parts[0]
  assert(result?.type === 'tool_result' && result.output.includes('Hello from AgentShell!'))

  const sidebar = page.getByRole('navigation', { name: 'Sessions', exact: true })
  const atlas = sidebar.getByRole('button', { name: 'Atlas, 2 sessions' })
  const first = sidebar.getByRole('link', { name: 'Save a file' })
  const second = sidebar.getByRole('link', { name: 'Read the saved file' })
  await first.waitFor()
  assert.equal(await atlas.getAttribute('aria-expanded'), 'true')
  assert.deepEqual(await sidebar.locator('.bot-collection a').allTextContents(), ['Read the saved file', 'Save a file'])
  assert.equal(await second.getAttribute('aria-current'), 'page')

  // Push both Atlas chats past the API's default page, with a bot named like the existing project.
  for (let i = 0; i <= 51; i++) {
    const store = await SessionStore.create(f.home, {
      bot: 'work',
      title: `Task ${i}`,
      model: f.input.model,
      approvalMode: 'ask',
    })
    if (i === 0) {
      store.meta.archived = true
      store.saveState(store.state)
    }
    store.release()
  }
  await page.reload()
  const work = sidebar.getByRole('button', { name: 'work, 51 sessions' })
  await work.waitFor()
  await second.waitFor()
  assert.equal(await sidebar.locator('.project:not(.bot-collection)').getByText('work', { exact: true }).count(), 1)
  assert.deepEqual(await sidebar.locator('.bot-collection > button > span:first-of-type').allTextContents(), [
    'work',
    'Atlas',
  ])
  await work.press('Enter')
  assert.equal(await sidebar.getByRole('link', { name: /^Task / }).count(), 51)
  assert.equal(await sidebar.getByRole('link', { name: 'Task 0', exact: true }).count(), 0)
  await sidebar.evaluate((nav) => {
    nav.scrollTop = 0
  })
  const search = page.getByRole('searchbox')
  await page.keyboard.press('ControlOrMeta+k')
  await search.fill('atLAs')
  const matches = page.getByRole('navigation', { name: 'Matching sessions' })
  assert.equal(await matches.getByRole('link').count(), 2)
  await matches.getByText('Read the saved file').click()
  await search.waitFor({ state: 'hidden' })
  assert(
    await second.evaluate((link) => {
      const bounds = link.closest('nav')?.getBoundingClientRect()
      const row = link.getBoundingClientRect()
      return bounds && row.top >= bounds.top && row.bottom <= bounds.bottom
    }),
  )
  await atlas.press('Space')
  await first.waitFor({ state: 'hidden' })
  assert.equal(await work.getAttribute('aria-expanded'), 'true')
  await work.click()

  await message.fill('Check again')
  await message.press('Enter')
  await log.getByText('Checked again.').waitFor()
  assert(!f.provider.requests.at(-1)?.system.includes('Technical editor'))
  await atlas.getByTitle('Working').waitFor()
  await page.keyboard.press('ControlOrMeta+k')
  await search.fill('Save a file')
  await search.press('Enter')
  await log.getByText('Saved in Atlas.').waitFor()
  await first.waitFor()
  assert.equal(await first.getAttribute('aria-current'), 'page')
  assert.equal(await work.getAttribute('aria-expanded'), 'false')
  await second.getByTitle('Working').waitFor()
  finishFollowUp()
  await second.getByTitle('Working').waitFor({ state: 'hidden' })

  for (const title of ['Read the saved file', 'Save a file']) {
    page.once('dialog', (dialog) => dialog.accept())
    await sidebar.getByRole('button', { name: `Delete ${title}` }).click()
    if (title === 'Read the saved file') await sidebar.getByRole('button', { name: 'Atlas, 1 session' }).waitFor()
  }
  await picker.waitFor()
  await sidebar.getByRole('button', { name: /^Atlas,/ }).waitFor({ state: 'hidden' })
  await page.reload()
  await picker.click()
  await button('Atlas').waitFor()
  assert(existsSync(join(workspace, 'shared.txt')))
}
