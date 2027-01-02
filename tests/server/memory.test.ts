import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { SessionController } from '../../src/server/controller'
import { SessionStore } from '../../src/server/store'
import { fixture } from '../agent/fixture'

const remember = {
  name: 'memory',
  input: { action: 'add', scope: 'bot', content: 'Prefer bun over npm.\nRun bun test before saying it works.' },
}

test('a bot session writes bot memory and a later session of the same bot has it injected', async () => {
  using f = fixture([{ toolCalls: [remember] }, { text: 'noted' }, { text: 'recalled' }, { text: 'unrelated' }])
  const open = async (bot: string) => {
    const store = await SessionStore.create(f.home, { model: f.input.model, bot, approvalMode: 'auto' })
    const session = new SessionController(store, {
      provider: f.provider,
      contextWindow: f.input.deps.contextWindow,
      requestApproval: async () => true,
    })
    return { session, store }
  }
  const first = await open('Tank')
  first.session.send('remember this')
  expect(await first.session.settled).toBe('done')
  expect(readFileSync(join(f.home, 'memory', 'bots', 'Tank', 'MEMORY.md'), 'utf8')).toBe(
    '- Prefer bun over npm.\n- Run bun test before saying it works.\n',
  )
  await first.session.destroy()

  const second = await open('Tank')
  second.session.send('what do you remember?')
  expect(await second.session.settled).toBe('done')
  const context = (index: number) =>
    (f.provider.requests[index]?.messages[0]?.parts ?? []).map((part) => ('text' in part ? part.text : '')).join('')
  expect(context(2)).toContain('<memory>')
  expect(context(2)).toContain('- Prefer bun over npm.')
  await second.session.destroy()

  const other = await open('Other')
  other.session.send('hi')
  expect(await other.session.settled).toBe('done')
  expect(context(3)).not.toContain('<memory>')
  await other.session.destroy()
})
