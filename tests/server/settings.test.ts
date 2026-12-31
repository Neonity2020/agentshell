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
  // Windows does not expose POSIX owner/mode bits; the link check below applies on every platform.
  if (process.platform !== 'win32') {
    chmodSync(file, 0o644)
    expect(() => new SettingsStore(f.home)).toThrow(ConfigError)
    chmodSync(file, 0o600)
  }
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

test('default DeepSeek Flash model tracks DEEPSEEK_API_KEY and keeps its 1M window after updates', async () => {
  using f = fixture()
  const originalKey = process.env.DEEPSEEK_API_KEY
  delete process.env.DEEPSEEK_API_KEY
  try {
    const model = { provider: 'deepseek', id: 'deepseek-flash' }
    const settings = new SettingsStore(f.home)
    expect(settings.view().defaultModel).toEqual(model)
    expect(settings.view().models).not.toContainEqual(expect.objectContaining(model))
    const store = await SessionStore.create(f.home, { cwd: f.cwd, model, approvalMode: 'ask' }, settings.redact)
    try {
      expect(settings.options(store).contextWindow).toBe(1_000_000)
      process.env.DEEPSEEK_API_KEY = crypto.randomUUID()
      expect(settings.view().models).toContainEqual({ ...model, contextWindow: 1_000_000 })
      const updated = await settings.update({ approvalMode: 'auto' })
      expect(updated.defaultModel).toEqual(model)
      expect(updated.models).toContainEqual({ ...model, contextWindow: 1_000_000 })
      expect(settings.options(store).contextWindow).toBe(1_000_000)
    } finally {
      store.release()
    }
  } finally {
    if (originalKey === undefined) delete process.env.DEEPSEEK_API_KEY
    else process.env.DEEPSEEK_API_KEY = originalKey
  }
})

test('setCredential writes private auth.json, activates and redacts immediately, and removes cleanly', async () => {
  using f = fixture()
  const originalKey = process.env.DEEPSEEK_API_KEY
  delete process.env.DEEPSEEK_API_KEY
  const authPath = join(f.home, 'auth.json')
  const other = crypto.randomUUID()
  const secret = `sk-${crypto.randomUUID()}`
  writeFileSync(authPath, JSON.stringify({ openai: other }), { mode: 0o600 })
  try {
    const settings = new SettingsStore(f.home)
    expect(settings.view().credentials?.deepseek).toBeUndefined()
    const saved = await settings.setCredential('deepseek', secret)
    expect(saved.credentials).toMatchObject({ deepseek: 'file', openai: 'file' })
    expect(saved.models).toContainEqual({ provider: 'deepseek', id: 'deepseek-flash', contextWindow: 1_000_000 })
    expect(JSON.stringify(saved)).not.toContain(secret)
    expect(settings.redact(`leak ${secret}`)).toBe('leak [redacted]')
    expect(JSON.parse(readFileSync(authPath, 'utf8'))).toEqual({ openai: other, deepseek: secret })

    const removed = await settings.setCredential('deepseek', null)
    expect(removed.credentials?.deepseek).toBeUndefined()
    expect(removed.credentials?.openai).toBe('file')
    expect(JSON.parse(readFileSync(authPath, 'utf8'))).toEqual({ openai: other })

    if (process.platform !== 'win32') {
      chmodSync(authPath, 0o644)
      await expect(settings.setCredential('deepseek', secret)).rejects.toThrow(ConfigError)
      expect(readFileSync(authPath, 'utf8')).toBe(`${JSON.stringify({ openai: other }, null, 2)}\n`)
    }
  } finally {
    if (originalKey === undefined) delete process.env.DEEPSEEK_API_KEY
    else process.env.DEEPSEEK_API_KEY = originalKey
  }
})

test('pricing is validated from config.json, passed to session options and kept off GET /api/settings', async () => {
  using f = fixture()
  const model = { provider: 'fake', id: 'priced' }
  const pricing = { 'fake/priced': { inputPerM: 2, outputPerM: 6, cachedPerM: 0.5 } }
  writeFileSync(join(f.home, 'config.json'), JSON.stringify({ pricing: { 'fake/priced': { inputPerM: -1 } } }))
  expect(() => new SettingsStore(f.home, f.provider)).toThrow(ConfigError)
  writeFileSync(join(f.home, 'config.json'), JSON.stringify({ pricing: { 'fake/priced': { inputPerM: 1, extra: 2 } } }))
  expect(() => new SettingsStore(f.home, f.provider)).toThrow(ConfigError)
  writeFileSync(join(f.home, 'config.json'), JSON.stringify({ pricing }))
  const settings = new SettingsStore(f.home, f.provider)
  const store = await SessionStore.create(f.home, { cwd: f.cwd, model, approvalMode: 'ask' }, settings.redact)
  try {
    expect(settings.options(store).pricing).toEqual(pricing)
    expect('pricing' in settings.view()).toBe(false)
  } finally {
    store.release()
  }
})
