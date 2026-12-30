import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { configSchema, createProvider, credentials } from '../agent/provider'
import type { Provider } from '../agent/types'
import { type ModelInfo, type ModelRef, type Settings, type SettingsUpdate, settingsSchema } from '../shared/protocol'
import { createRedactorWithValues } from './auth'
import { agentSettings, ConfigError, contextWindowFor, readAgentConfig } from './config'
import { writeFileAtomic } from './fs'
import type { SessionStore } from './store'

function readAuth(home: string): Record<string, string> {
  try {
    const fd = openSync(join(home, 'auth.json'), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const file = fstatSync(fd)
      if (!file.isFile() || (file.mode & 0o7777) !== 0o600) throw new Error()
      return z.record(z.string(), z.string().trim().min(1)).parse(JSON.parse(readFileSync(fd, 'utf8')))
    } finally {
      closeSync(fd)
    }
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return {}
    throw new ConfigError('Expected a valid auth.json file with permissions 0600.')
  }
}

export class SettingsStore {
  config
  private readonly keys
  private readonly secrets = new Set<string>()
  private filter
  private writing = Promise.resolve()

  constructor(
    private readonly home: string,
    private readonly provider?: Provider,
    token?: string,
  ) {
    this.config = agentSettings(home)
    this.keys = readAuth(home)
    for (const value of Object.values(this.keys)) this.secrets.add(value)
    if (token) this.secrets.add(token)
    this.filter = this.redactor()
  }

  private redactor() {
    // An in-flight turn can still use the previous provider credentials after a settings change.
    for (const { apiKeyEnv } of Object.values(this.config.providers)) {
      const value = apiKeyEnv && process.env[apiKeyEnv]
      if (value) this.secrets.add(value)
    }
    return createRedactorWithValues([...this.secrets])
  }

  readonly redact = (text: string) => this.filter(text)

  view(): Settings {
    const { defaultModel, providers, approvalMode, compactionThreshold, compactionModel } = this.config
    const models = new Map<string, ModelInfo>()
    for (const model of this.provider?.listModels() ?? []) models.set(`${model.provider}/${model.id}`, model)
    for (const model of [...(this.config.models ?? []), defaultModel, compactionModel]) {
      if (!model) continue
      const { apiKey, authToken } = credentials(model.provider, providers, this.keys)
      if (model.provider !== this.provider?.id && !apiKey && !authToken) continue
      const id = `${model.provider}/${model.id}`
      if (!models.has(id)) models.set(id, model)
    }
    return settingsSchema.parse({
      defaultModel,
      providers,
      approvalMode,
      compactionThreshold,
      compactionModel,
      models: [...models.values()],
      contextWindow: contextWindowFor(this.config),
    })
  }

  update(patch: SettingsUpdate) {
    const result = this.writing.then(async () => {
      const current = readAgentConfig(this.home)
      const next = { ...current, ...patch }
      if (patch.providers) next.providers = { ...current.providers, ...patch.providers }
      if (patch.contextWindow !== undefined && typeof current.contextWindow === 'object')
        next.contextWindow = { ...current.contextWindow, default: patch.contextWindow }
      if (next.compactionModel === null) delete next.compactionModel
      const config = agentSettings(this.home, configSchema.parse(next))
      await writeFileAtomic(join(this.home, 'config.json'), `${JSON.stringify(next, null, 2)}\n`)
      this.config = config
      this.filter = this.redactor()
      return this.view()
    })
    // A failed write is returned to its caller and must not block later updates.
    this.writing = result.then(
      () => undefined,
      () => undefined,
    )
    return result
  }

  options(store: SessionStore) {
    const { model } = store.meta
    const { providers, compactionModel, compactionThreshold } = this.config
    // History must open even when the provider has no credentials yet.
    const providerFor = (ref: ModelRef): Provider =>
      this.provider ?? {
        id: ref.provider,
        listModels: () => [ref],
        stream: (req) => createProvider({ model: ref, sessionDir: store.dir, providers, keys: this.keys }).stream(req),
      }
    const summary = compactionModel?.provider === model.provider ? compactionModel : undefined
    return {
      provider: providerFor(model),
      contextWindow: contextWindowFor(this.config, model),
      compactionThreshold,
      compactionModel: summary,
      compactionProvider: summary && providerFor(summary),
    }
  }
}
