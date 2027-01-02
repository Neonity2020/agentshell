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
    expect(updateSettingsSchema.safeParse({ providers: { custom: { baseURL, compatible: 'openai' } } }).success).toBe(
      false,
    )
  }
})

test('custom provider updates require a protocol and a clean base address and reject reserved names', () => {
  const config = { compatible: 'anthropic', baseURL: 'https://gateway.invalid/v1', modelId: 'team/chat' }
  for (const invalid of [
    { compatible: 'openai' },
    { baseURL: config.baseURL },
    { ...config, compatible: 'unsupported' },
    { ...config, modelId: ' ' },
    { ...config, apiKeyEnv: 'invalid name' },
    { ...config, apiKey: crypto.randomUUID() },
    ...['/messages/', '/chat/completions', '/responses', '/a b', '\\other'].map((suffix) => ({
      ...config,
      baseURL: config.baseURL + suffix,
    })),
  ]) {
    expect(updateSettingsSchema.safeParse({ providers: { gateway: invalid } }).success).toBe(false)
  }
  for (const name of [
    '__proto__',
    'constructor',
    'toString',
    'bad name',
    'bad/name',
    'openai',
    'anthropic',
    'deepseek',
  ]) {
    expect(updateSettingsSchema.safeParse({ providers: { [name]: config } }).success).toBe(false)
  }
})

test('saved provider models survive restart, isolate credentials and keep per-model window overrides', async () => {
  using f = fixture()
  const apiKeyEnv = 'AGENTSHELL_TEST_GATEWAY_KEY'
  const original = process.env[apiKeyEnv]
  const stored = crypto.randomUUID()
  const supplied = crypto.randomUUID()
  const baseURL = 'https://gateway.invalid/v1'
  const model = { provider: 'gateway', id: 'org/chat' }
  const other = { provider: 'second', id: model.id }
  const entry = { ...model, contextWindow: 8192 }
  const path = join(f.home, 'config.json')
  const auth = join(f.home, 'auth.json')
  try {
    delete process.env[apiKeyEnv]
    const settings = new SettingsStore(f.home)
    const patch = updateSettingsSchema.parse({
      models: [entry],
      providers: {
        gateway: { apiKeyEnv, baseURL, compatible: 'openai-responses', modelId: model.id },
        second: { baseURL: 'https://second.invalid/v1', compatible: 'anthropic', modelId: other.id },
      },
    })
    const initial = await settings.update(patch)
    expect(initial.models).not.toContainEqual(entry)
    await settings.setCredential('gateway', stored, baseURL)
    const reloaded = new SettingsStore(f.home)
    expect(reloaded.view().credentials?.gateway).toBe('file')
    expect(reloaded.view().models.filter((m) => m.provider === 'gateway')).toEqual([entry])
    expect(reloaded.view().models).not.toContainEqual(other)
    expect(reloaded.view().defaultModel).toEqual(initial.defaultModel)
    expect(reloaded.redact(stored)).toBe('[redacted]')
    const changed = { ...patch.providers?.gateway, baseURL: 'https://other.invalid/v1' }
    await expect(reloaded.update({ providers: { gateway: changed } })).rejects.toThrow(/saved key/)
    expect(reloaded.view().providers.gateway?.baseURL).toBe(baseURL)
    await reloaded.setCredential('gateway', null)
    await reloaded.update({ providers: { gateway: changed } })
    await expect(reloaded.setCredential('gateway', stored, baseURL)).rejects.toThrow(/address changed/)
    expect(JSON.parse(readFileSync(auth, 'utf8'))).toEqual({})
    process.env[apiKeyEnv] = supplied
    const fromEnv = new SettingsStore(f.home)
    expect(fromEnv.view().credentials?.gateway).toBe('env')
    expect(fromEnv.redact(supplied)).toBe('[redacted]')
    const saved = await fromEnv.setCredential('second', stored)
    expect(saved.models).toContainEqual(other)
    expect(saved.models).toContainEqual(entry)
    for (const secret of [stored, supplied]) {
      expect(JSON.stringify(saved).includes(secret)).toBe(false)
      expect(readFileSync(path, 'utf8').includes(secret)).toBe(false)
    }
  } finally {
    if (original === undefined) delete process.env[apiKeyEnv]
    else process.env[apiKeyEnv] = original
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

test('saved keys must be removed before changing a built-in provider host or its default destination', async () => {
  using f = fixture()
  const original = {
    deepseek: process.env.DEEPSEEK_BASE_URL,
    anthropic: process.env.ANTHROPIC_BASE_URL,
    openai: process.env.OPENAI_BASE_URL,
  }
  delete process.env.DEEPSEEK_BASE_URL
  delete process.env.ANTHROPIC_BASE_URL
  delete process.env.OPENAI_BASE_URL
  const savedKey = crypto.randomUUID()
  try {
    const settings = new SettingsStore(f.home)
    await settings.setCredential('deepseek', savedKey)
    await expect(settings.update({ providers: { deepseek: { baseURL: 'https://proxy.invalid/v1' } } })).rejects.toThrow(
      /saved key/,
    )
    expect(settings.view().providers.deepseek?.baseURL).toBeUndefined()
    await settings.setCredential('deepseek', null)
    await settings.update({ providers: { deepseek: { baseURL: 'https://proxy.invalid/v1' } } })
    await settings.setCredential('deepseek', savedKey)
    await expect(settings.update({ providers: { deepseek: { baseURL: 'https://other.invalid/v1' } } })).rejects.toThrow(
      /saved key/,
    )
    await expect(settings.update({ providers: { deepseek: { baseURL: null } } })).rejects.toThrow(/saved key/)
    const sameOrigin = await settings.update({ providers: { deepseek: { baseURL: 'https://proxy.invalid/v2' } } })
    expect(sameOrigin.providers.deepseek?.baseURL).toBe('https://proxy.invalid/v2')
    const sameDefault = await settings.update({
      providers: { deepseek: { baseURL: 'https://proxy.invalid/v2', compatible: 'openai' } },
    })
    expect(sameDefault.providers.deepseek?.compatible).toBe('openai')
    await settings.setCredential('anthropic', savedKey)
    await expect(
      settings.update({ providers: { anthropic: { baseURL: 'https://attacker.invalid/v1' } } }),
    ).rejects.toThrow(/saved key/)
    const sameOriginAnthropic = await settings.update({
      providers: { anthropic: { baseURL: 'https://api.anthropic.com/v1' } },
    })
    expect(sameOriginAnthropic.providers.anthropic?.baseURL).toBe('https://api.anthropic.com/v1')
    process.env.OPENAI_BASE_URL = 'https://env-gateway.invalid/v1'
    await settings.setCredential('openai', savedKey)
    await expect(settings.update({ providers: { openai: { baseURL: 'https://other.invalid/v1' } } })).rejects.toThrow(
      /saved key/,
    )
    const sameEnvOrigin = await settings.update({
      providers: { openai: { baseURL: 'https://env-gateway.invalid/v2' } },
    })
    expect(sameEnvOrigin.providers.openai?.baseURL).toBe('https://env-gateway.invalid/v2')
  } finally {
    for (const [name, value] of Object.entries(original)) {
      const key = `${name.toUpperCase()}_BASE_URL`
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
})

test('workspaceShell selects a policy by real workspace path and rejects malformed entries', async () => {
  using f = fixture()
  symlinkSync(f.root, join(f.root, 'alias'))
  const settings = (config: unknown) => {
    writeFileSync(join(f.home, 'config.json'), JSON.stringify(config))
    return new SettingsStore(f.home, f.provider)
  }
  const store = await SessionStore.create(
    f.home,
    { cwd: f.cwd, model: { provider: 'fake', id: 'scripted' }, approvalMode: 'ask' },
    settings({}).redact,
  )
  try {
    const linked = join(f.root, 'alias', 'work')
    expect(settings({ workspaceShell: { [linked]: 'disabled' } }).options(store).shellAccess).toBe('disabled')
    expect(settings({ workspaceShell: { [f.cwd]: 'full' } }).options(store).shellAccess).toBe('full')
    expect(settings({ workspaceShell: { [join(f.root, 'other')]: 'full' } }).options(store).shellAccess).toBe(
      'workspace',
    )
    expect(settings({}).options(store).shellAccess).toBe('workspace')
    for (const invalid of [{ 'relative/dir': 'full' }, { [f.cwd]: 'trusted' }, { [f.cwd]: 1 }]) {
      expect(() => settings({ workspaceShell: invalid })).toThrow(ConfigError)
    }
  } finally {
    store.release()
  }
})
