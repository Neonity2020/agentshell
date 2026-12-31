import assert from 'node:assert/strict'
import { readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Page } from 'playwright'
import { extensionConfigSchema } from '../../src/shared/protocol'

export const demoServer = {
  name: 'demo',
  enabled: true,
  transport: 'stdio' as const,
  command: process.execPath,
  args: [join(import.meta.dir, '../agent/mcp-fixture.ts')],
  env: [] as string[],
}
export const demoSkill = '---\nname: unit-tests\ndescription: Review extension coverage\n---\nRun the extension tests.'

export async function checkExtensions(page: Page, home: string) {
  const region = page.getByRole('region', { name: 'Extensions' })
  await region.getByRole('button', { name: 'Add MCP server', exact: true }).waitFor()
  assert(await region.getByText('No MCP servers configured.').isVisible())
  assert(await region.getByText('No skills imported.').isVisible())
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const saved = () => extensionConfigSchema.parse(JSON.parse(readFileSync(join(home, 'extensions.json'), 'utf8')))
  const confirm = async (trigger: () => Promise<void>, message: string, accept: boolean) => {
    const handled = Promise.withResolvers<void>()
    page.once('dialog', (dialog) => {
      assert.equal(dialog.message(), message)
      void (accept ? dialog.accept() : dialog.dismiss()).then(() => handled.resolve())
    })
    await trigger()
    await handled.promise
  }

  await region.getByRole('button', { name: 'Add MCP server', exact: true }).click()
  let serverDialog = page.getByRole('dialog', { name: 'Add MCP server' })
  await serverDialog.waitFor()
  await button('Save extension').click()
  await serverDialog.getByText(/Check the server name, command or URL/).waitFor()
  await serverDialog.getByLabel('Server name').fill('demo')
  await serverDialog.getByLabel('Transport').selectOption('http')
  await serverDialog.getByLabel('Server URL').fill('http://example.invalid/mcp')
  await button('Test connection').click()
  await serverDialog.getByText(/Check the server name, command or URL/).waitFor()
  await serverDialog.getByLabel('Transport').selectOption('stdio')
  await serverDialog.getByLabel('Command').fill(demoServer.command)
  await serverDialog.getByLabel('Arguments (one per line)').fill(demoServer.args.join('\n'))
  await serverDialog.getByLabel('Environment variables (one name per line)').fill('AGENTSHELL_HOME')
  await button('Test connection').click()
  await serverDialog.getByText(/Check the server name, command or URL/).waitFor()
  await serverDialog.getByLabel('Environment variables (one name per line)').fill('')
  await button('Test connection').click()
  const tools = serverDialog.getByRole('status')
  await tools.getByText('2 tools available:').waitFor()
  assert.deepEqual(await tools.locator('code').allTextContents(), ['echo', 'echo.second'])
  assert(await serverDialog.evaluate((el) => el.scrollWidth <= el.clientWidth))
  await button('Save extension').click()
  await serverDialog.waitFor({ state: 'hidden' })
  await page.getByText('Extensions saved. Changes apply from the next turn.').waitFor()
  assert.deepEqual(saved(), { servers: [demoServer], skills: [] })
  if (process.platform !== 'win32') assert.equal(statSync(join(home, 'extensions.json')).mode & 0o777, 0o600)
  const demoRow = region.getByRole('region', { name: 'demo' })
  await demoRow.waitFor()
  assert.equal(await demoRow.getAttribute('data-enabled'), 'true')

  await demoRow.getByRole('checkbox', { name: 'Enabled' }).click()
  await region.locator('.extension-item[aria-label="demo"][data-enabled="false"]').waitFor()
  assert.equal(saved().servers[0]?.enabled, false)
  await demoRow.getByRole('checkbox', { name: 'Enabled' }).click()
  await region.locator('.extension-item[aria-label="demo"][data-enabled="true"]').waitFor()
  assert.equal(saved().servers[0]?.enabled, true)

  await page.route(
    '**/api/extensions',
    (route) =>
      route.request().method() === 'PUT'
        ? route.fulfill({
            status: 409,
            json: { error: { code: 'conflict', message: 'Extensions changed. Reload before saving.' } },
          })
        : route.continue(),
    { times: 1 },
  )
  await demoRow.getByRole('checkbox', { name: 'Enabled' }).click()
  await region.getByText('Extensions changed. Reload before saving.').waitFor()
  assert(await demoRow.getByRole('checkbox', { name: 'Enabled' }).isChecked())
  assert.equal(saved().servers[0]?.enabled, true)
  await region.getByRole('button', { name: 'Reload', exact: true }).click()
  await region.getByText('Extensions changed. Reload before saving.').waitFor({ state: 'hidden' })

  await demoRow.getByRole('button', { name: 'Edit', exact: true }).click()
  serverDialog = page.getByRole('dialog', { name: 'Edit MCP server' })
  await serverDialog.waitFor()
  assert.equal(await serverDialog.getByLabel('Server name').inputValue(), 'demo')
  assert.equal(await serverDialog.getByLabel('Server name').isEditable(), false)
  assert.equal(await serverDialog.getByLabel('Command').inputValue(), demoServer.command)
  await serverDialog.getByLabel('Environment variables (one name per line)').fill('DEMO_FLAG')
  await button('Save extension').click()
  await serverDialog.waitFor({ state: 'hidden' })
  assert.deepEqual(saved().servers, [{ ...demoServer, env: ['DEMO_FLAG'] }])

  await region.getByRole('button', { name: 'Add MCP server', exact: true }).click()
  serverDialog = page.getByRole('dialog', { name: 'Add MCP server' })
  await serverDialog.getByLabel('Server name').fill('remote')
  await serverDialog.getByLabel('Transport').selectOption('http')
  await serverDialog.getByLabel('Server URL').fill('https://mcp.invalid/mcp')
  await serverDialog.getByLabel('Bearer token environment variable').fill('MCP_TOKEN')
  await serverDialog.getByText(/credentials are never saved/).waitFor()
  await button('Save extension').click()
  await serverDialog.waitFor({ state: 'hidden' })
  assert.deepEqual(saved().servers[1], {
    name: 'remote',
    enabled: true,
    transport: 'http',
    url: 'https://mcp.invalid/mcp',
    bearerEnv: 'MCP_TOKEN',
  })
  assert(!readFileSync(join(home, 'extensions.json'), 'utf8').includes('Bearer '))
  const remoteRow = region.getByRole('region', { name: 'remote' })
  await remoteRow.waitFor()
  await confirm(
    () => remoteRow.getByRole('button', { name: 'Delete', exact: true }).click(),
    'Delete MCP server “remote”?',
    false,
  )
  assert(await remoteRow.isVisible())
  assert.equal(saved().servers.length, 2)
  await confirm(
    () => remoteRow.getByRole('button', { name: 'Delete', exact: true }).click(),
    'Delete MCP server “remote”?',
    true,
  )
  await remoteRow.waitFor({ state: 'hidden' })
  assert.deepEqual(saved().servers, [{ ...demoServer, env: ['DEMO_FLAG'] }])

  const skillFile = join(home, 'skill-import.md')
  writeFileSync(skillFile, demoSkill)
  await region.getByRole('button', { name: 'Import SKILL.md', exact: true }).click()
  let skillDialog = page.getByRole('dialog', { name: 'Import SKILL.md' })
  await skillDialog.waitFor()
  await button('Save extension').click()
  await skillDialog.getByText(/Enter SKILL.md content/).waitFor()
  await skillDialog.getByLabel('SKILL.md file').setInputFiles(skillFile)
  await skillDialog.getByText('skill-import.md', { exact: true }).waitFor()
  await page.waitForFunction(
    (expected) =>
      document.querySelector<HTMLTextAreaElement>('dialog[aria-label="Import SKILL.md"] textarea')?.value === expected,
    demoSkill,
  )
  await button('Save extension').click()
  await skillDialog.waitFor({ state: 'hidden' })
  assert.deepEqual(saved().skills, [{ source: demoSkill, enabled: true }])
  const skillRow = region.getByRole('region', { name: 'unit-tests' })
  await skillRow.getByText('Review extension coverage').waitFor()

  await skillRow.getByRole('checkbox', { name: 'Enabled' }).click()
  await region.locator('.extension-item[aria-label="unit-tests"][data-enabled="false"]').waitFor()
  assert.equal(saved().skills[0]?.enabled, false)
  await skillRow.getByRole('checkbox', { name: 'Enabled' }).click()
  await region.locator('.extension-item[aria-label="unit-tests"][data-enabled="true"]').waitFor()
  assert.equal(saved().skills[0]?.enabled, true)

  const updatedSkill = demoSkill.replace('Run the extension tests.', 'Run the updated extension tests.')
  await skillRow.getByRole('button', { name: 'Edit', exact: true }).click()
  skillDialog = page.getByRole('dialog', { name: 'Edit SKILL.md' })
  await skillDialog.waitFor()
  assert.equal(await skillDialog.getByLabel('SKILL.md content').inputValue(), demoSkill)
  await skillDialog.getByLabel('SKILL.md content').fill(updatedSkill)
  await button('Save extension').click()
  await skillDialog.waitFor({ state: 'hidden' })
  assert.deepEqual(saved().skills, [{ source: updatedSkill, enabled: true }])

  const temporarySkill = '---\nname: temp-skill\ndescription: Temporary skill\n---\nRemove me.'
  await region.getByRole('button', { name: 'Import SKILL.md', exact: true }).click()
  skillDialog = page.getByRole('dialog', { name: 'Import SKILL.md' })
  await skillDialog.getByLabel('SKILL.md content').fill(temporarySkill)
  await button('Save extension').click()
  await skillDialog.waitFor({ state: 'hidden' })
  const tempRow = region.getByRole('region', { name: 'temp-skill' })
  await tempRow.waitFor()
  assert.equal(saved().skills.length, 2)
  await confirm(
    () => tempRow.getByRole('button', { name: 'Delete', exact: true }).click(),
    'Delete skill “temp-skill”?',
    false,
  )
  assert(await tempRow.isVisible())
  assert.equal(saved().skills.length, 2)
  await confirm(
    () => tempRow.getByRole('button', { name: 'Delete', exact: true }).click(),
    'Delete skill “temp-skill”?',
    true,
  )
  await tempRow.waitFor({ state: 'hidden' })
  assert.deepEqual(saved().skills, [{ source: updatedSkill, enabled: true }])
  assert.deepEqual(saved().servers, [{ ...demoServer, env: ['DEMO_FLAG'] }])
}
