import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Page } from 'playwright'

interface GatewayCall {
  path: string
  search: string
  headers: Headers
}

function startGateway() {
  const calls: GatewayCall[] = []
  let failing = false
  let route: unknown = null
  let seq = 0
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(req) {
      const url = new URL(req.url)
      calls.push({ path: url.pathname, search: url.search, headers: new Headers(req.headers) })
      if (failing) return Response.json({ error: 'gateway unavailable' }, { status: 503 })
      if (url.pathname === '/api/hello') return Response.json({ name: 'magpie', version: '9.9.9' })
      if (url.pathname === '/v1/models')
        return Response.json({
          data: [
            { id: 'auto/team', display_name: 'Team', context_window: 200000, unknown_field: true },
            { id: 'group/fast', label: 'Fast' },
            { id: 'vendor/model', owned_by: 'vendor' },
          ],
        })
      if (url.pathname === '/v1/magpie/route') return Response.json({ route, seq })
      return Response.json({ error: 'not found' }, { status: 404 })
    },
  })
  assert(server.port)
  return {
    url: `http://127.0.0.1:${server.port}`,
    calls,
    set failing(value: boolean) {
      failing = value
    },
    set route(value: unknown) {
      route = value
      seq++
    },
    close: () => server.stop(true),
  }
}

export async function checkMagpie(page: Page, home: string) {
  const gateway = startGateway()
  try {
    const section = page.getByRole('group', { name: 'Magpie gateway', exact: true })
    await section.waitFor()
    await section.getByText('Gateway address: http://127.0.0.1:3425').waitFor()
    await section.getByText('Local gateway (implicit key)').waitFor()
    await section.getByText('Not checked yet').waitFor()
    await section.getByText('Refresh to load available models and route groups.').waitFor()
    const base = section.locator('input[name="baseURL"]')
    const protocol = section.locator('select[name="protocol"]')
    const key = section.locator('input[type=password]')
    const click = (name: string) => section.getByRole('button', { name, exact: true }).click()

    await protocol.selectOption('openai-responses')
    await base.fill(`${gateway.url}/v1/`)
    assert.equal(gateway.calls.length, 0)
    const secret = crypto.randomUUID()
    await key.fill(secret)
    await click('Save Magpie settings')
    await section.getByText('Magpie settings saved').waitFor()
    await section.getByText(`Gateway address: ${gateway.url}`).waitFor()
    await section.getByText('Saved in auth.json (0600)').waitFor()
    assert.equal(await key.inputValue(), '')
    assert.equal(gateway.calls.length, 0)
    assert.equal(JSON.parse(readFileSync(join(home, 'auth.json'), 'utf8')).magpie, secret)
    assert(!readFileSync(join(home, 'config.json'), 'utf8').includes(secret))
    assert(!(await section.innerHTML()).includes(secret))

    await click('Refresh gateway')
    await section.getByText('Reachable · v9.9.9').waitFor()
    await section.getByText('Route groups (2)').waitFor()
    await section.locator('[data-route-group="true"]').filter({ hasText: 'auto/team' }).waitFor()
    await section.locator('[data-route-group="true"]').filter({ hasText: 'group/fast' }).waitFor()
    await section.getByText('Models (1)').waitFor()
    await section.locator('.magpie-models li').filter({ hasText: 'vendor/model' }).waitFor()
    const modelsCall = gateway.calls.find((call) => call.path === '/v1/models')
    assert(modelsCall)
    assert.equal(modelsCall.headers.get('authorization'), `Bearer ${secret}`)
    assert.equal(modelsCall.headers.get('x-api-key'), null)

    gateway.failing = true
    await click('Refresh gateway')
    await section.getByText('Unreachable').waitFor()
    await section.getByText(/answered HTTP 503/).waitFor()
    await section.getByText('No models yet. Refresh the gateway to load the catalog.').waitFor()
    gateway.failing = false

    await click('Remove saved key')
    await section.getByText('Saved Magpie key removed').waitFor()
    await section.getByText('Local gateway (implicit key)').waitFor()
    assert.equal(JSON.parse(readFileSync(join(home, 'auth.json'), 'utf8')).magpie, undefined)
  } finally {
    await gateway.close()
  }
}

export async function checkMagpieRoute(page: Page) {
  const gateway = startGateway()
  try {
    const token = await page.evaluate(() => localStorage.getItem('agentshell.token'))
    assert(token)
    const putSettings = async (body: unknown) => {
      const status = await page.evaluate(
        async ({ token, body }) => {
          const res = await fetch('/api/settings', {
            method: 'PUT',
            headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
            body: JSON.stringify(body),
          })
          return res.status
        },
        { token, body },
      )
      assert.equal(status, 200)
    }
    const sessionId = new URL(page.url()).pathname.split('/').at(-1)
    assert(sessionId)
    const switchButton = page.getByRole('button', { name: 'Switch model' })
    const original = await switchButton.getAttribute('title')
    assert(original)
    await putSettings({ providers: { magpie: { baseURL: gateway.url, compatible: 'anthropic' } } })
    gateway.route = null
    const firstResponse = page.waitForResponse((res) => res.url().includes('/magpie/route'))
    await switchButton.click()
    await page.getByLabel('Session model').fill('magpie/auto/team')
    await page.getByRole('button', { name: 'Switch', exact: true }).click()
    await page.getByRole('button', { name: 'Switch model' }).getByText('auto/team').waitFor()
    assert.equal((await firstResponse).status(), 200)
    await page.waitForFunction(() => !document.querySelector('.magpie-route'))

    gateway.route = {
      asked: 'auto/team',
      group: 'auto/team',
      rule: { name: 'fast', pick: 'high' },
      model: 'vendor/active',
      done: true,
      status: 'ok',
      served: 'vendor/active',
      tries: [{ model: 'vendor/fallback', account: 'acct', fail: { reason: 'rate_limited' } }],
    }
    await page.reload()
    await page.getByText('Connected', { exact: true }).waitFor()
    const band = page.locator('.magpie-route')
    await band.waitFor()
    await band.getByText('Served by vendor/active', { exact: true }).waitFor()
    const text = await band.textContent()
    assert(text?.includes('Status: ok'))
    assert(text?.includes('Group: auto/team'))
    assert(text?.includes('Rule: fast'))
    assert(text?.includes('Pick: high'))
    assert(text?.includes('vendor/fallback: rate_limited · Account: acct'))
    const routeCalls = gateway.calls.filter((call) => call.path === '/v1/magpie/route')
    assert(routeCalls.length >= 2)
    for (const call of routeCalls) {
      assert.equal(new URLSearchParams(call.search).get('session'), sessionId)
    }

    await page.getByRole('button', { name: 'Switch model' }).click()
    await page.getByLabel('Session model').fill(original)
    await page.getByRole('button', { name: 'Switch', exact: true }).click()
    await band.waitFor({ state: 'hidden' })
    await putSettings({ providers: { magpie: { baseURL: null, compatible: 'anthropic' } } })
  } finally {
    await gateway.close()
  }
}
