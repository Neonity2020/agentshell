import { expect, test } from 'bun:test'
import { chmodSync, readFileSync, renameSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ConfigError } from '../../src/server/config'
import { SettingsStore } from '../../src/server/settings'
import { SessionStore } from '../../src/server/store'
import { updateSettingsSchema } from '../../src/shared/protocol'
import { fixture } from '../agent/fixture'

test('malformed provider URLs fail validation without throwing on the client', () => {
  for (const baseURL of [
    'invalid',
    'http://',
    'https://example.org:abc/',
    'https://user@example.org',
    'https://example.org?#',
  ]) {
    expect(updateSettingsSchema.safeParse({ providers: { custom: { baseURL } } }).success).toBe(false)
  }
})

test('auth.json must be a private regular file, never a symlink', () => {
  using f = fixture()
  const file = join(f.home, 'auth.json')
  writeFileSync(file, '{}', { mode: 0o600 })
  chmodSync(file, 0o644)
  expect(() => new SettingsStore(f.home)).toThrow(ConfigError)
  chmodSync(file, 0o600)
  expect(() => new SettingsStore(f.home)).not.toThrow()
  const target = join(f.home, 'other')
  renameSync(file, target)
  symlinkSync(target, file)
  expect(() => new SettingsStore(f.home)).toThrow(ConfigError)
})

test('providers without keys stay out of suggestions and cross-provider summaries use the session model', async () => {
  using f = fixture()
  const model = { provider: 'local', id: 'chat' }
  const config = {
    defaultModel: model,
    compactionModel: { provider: 'fake', id: 'other' },
    models: [{ ...model, contextWindow: 4096 }],
    providers: { local: { compatible: 'openai', apiKeyEnv: 'AGENTSHELL_OFFLINE_MISSING_KEY' } },
  }
  writeFileSync(join(f.home, 'config.json'), JSON.stringify(config))
  const settings = new SettingsStore(f.home, f.provider)
  const store = await SessionStore.create(f.home, { cwd: f.cwd, model, approvalMode: 'ask' }, settings.redact)
  try {
    expect(settings.view().models.map((m) => m.provider)).not.toContain('local')
    expect(settings.options(store).contextWindow).toBe(4096)
    expect(settings.options(store).compactionProvider).toBeUndefined()
    await settings.update({ compactionModel: { ...model, id: 'short' } })
    expect(settings.options(store).compactionProvider).toBe(f.provider)
  } finally {
    store.release()
  }
})

test('a damaged config is not overwritten or applied and a subsequent write can succeed', async () => {
  using f = fixture()
  const settings = new SettingsStore(f.home)
  const path = join(f.home, 'config.json')
  writeFileSync(path, '{')
  await expect(settings.update({ compactionThreshold: 0.4 })).rejects.toThrow(ConfigError)
  expect(settings.view().compactionThreshold).toBe(0.7)
  expect(readFileSync(path, 'utf8')).toBe('{')
  writeFileSync(path, '{}')
  expect((await settings.update({ compactionThreshold: 0.4 })).compactionThreshold).toBe(0.4)
})
