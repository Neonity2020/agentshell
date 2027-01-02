import { realpathSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import {
  type AgentConfig,
  configSchema,
  createProvider,
  credentials,
  DEFAULT_ANTHROPIC_BASE_URL,
  DEFAULT_DEEPSEEK_BASE_URL,
  DEFAULT_DEEPSEEK_OPENAI_BASE_URL,
  DEFAULT_OPENAI_BASE_URL,
} from '../agent/provider'
import {
  magpieStatus as buildMagpieStatus,
  fetchMagpieRoute,
  type MagpieCatalog,
  magpieBaseUrl,
  magpieCredential,
  refreshMagpieCatalog,
} from '../agent/provider/magpie'
import { webSearchTool } from '../agent/tools/web-search'
import type { Provider } from '../agent/types'
import {
  type BotPersona,
  botNameSchema,
  botPersonaSchema,
  builtinProviders,
  type CredentialSource,
  emptyPersona,
  type MagpieRouteResponse,
  type MagpieStatus,
  type ModelInfo,
  type ModelRef,
  magpieProvider,
  type Settings,
  type SettingsUpdate,
  settingsSchema,
  type WebSearchUpdate,
} from '../shared/protocol'
import { createRedactorWithValues } from './auth'
import { agentSettings, ConfigError, contextWindowFor, readAgentConfig } from './config'
import { readPrivateJson, writeFileAtomic } from './fs'
import { ApiError } from './http'
import { type SessionStore, workspace } from './store'
import { readWebSearch, saveWebSearch, searchKey, searchView } from './web-search'

type ProviderConfig = NonNullable<AgentConfig['providers']>[string]

function providerOrigin(name: string, config: ProviderConfig | undefined): string | undefined {
  if (name === magpieProvider) {
    try {
      return new URL(magpieBaseUrl(config ? { [name]: config } : undefined)).origin
    } catch {
      return undefined
    }
  }
  let raw = config?.baseURL
  if (!raw && builtinProviders.includes(name)) {
    if (name === 'anthropic') raw = process.env.ANTHROPIC_BASE_URL || DEFAULT_ANTHROPIC_BASE_URL
    else if (name === 'deepseek')
      raw =
        config?.compatible === 'openai'
          ? DEFAULT_DEEPSEEK_OPENAI_BASE_URL
          : process.env.DEEPSEEK_BASE_URL || DEFAULT_DEEPSEEK_BASE_URL
    else raw = process.env.OPENAI_BASE_URL || DEFAULT_OPENAI_BASE_URL
  }
  if (!raw) return undefined
  try {
    return new URL(raw).origin
  } catch {
    return undefined
  }
}

function realpathOrNull(path: string) {
  try {
    return realpathSync(path)
  } catch {
    return null
  }
}

// Settings name workspaces by path, but a linked or differently written path must still select the intended policy.
function shellAccessFor(
  configured: Record<string, 'workspace' | 'disabled' | 'full'> | undefined,
  cwd: string,
): 'workspace' | 'disabled' | 'full' {
  if (!configured) return 'workspace'
  const direct = configured[cwd]
  if (direct) return direct
  const canonical = realpathOrNull(cwd)
  if (!canonical) return 'workspace'
  for (const [path, access] of Object.entries(configured)) {
    if (realpathOrNull(path) === canonical) return access
  }
  return 'workspace'
}

const personasSchema = z
  .array(z.strictObject({ bot: botNameSchema, persona: botPersonaSchema }))
  .refine((entries) => new Set(entries.map(({ bot }) => bot)).size === entries.length)

function readAuth(home: string): Record<string, string> {
  try {
    return z.record(z.string(), z.string().trim().min(1)).parse(readPrivateJson(join(home, 'auth.json')))
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return {}
    throw new ConfigError('Expected a valid auth.json file with permissions 0600.')
  }
}

export class SettingsStore {
  config
  private keys: Record<string, string>
  private readonly secrets = new Set<string>()
  private filter
  private writing = Promise.resolve()
  private magpieCatalog: MagpieCatalog = { models: [] }

  constructor(
    private readonly home: string,
    private readonly provider?: Provider,
    token?: string,
  ) {
    this.config = agentSettings(home)
    this.keys = readAuth(home)
    for (const value of Object.values(this.keys)) this.secrets.add(value)
    if (token) this.secrets.add(token)
    this.optionalSearch()
    this.filter = this.redactor()
  }

  private rememberSearchKeys(config: ReturnType<typeof readWebSearch>) {
    const size = this.secrets.size
    for (const value of Object.values(config.keys)) if (value) this.secrets.add(value)
    if (this.secrets.size !== size) this.filter = this.redactor()
    return config
  }

  private optionalSearch() {
    try {
      return this.rememberSearchKeys(readWebSearch(this.home))
    } catch (error) {
      // An unreadable optional integration must not prevent local sessions from opening.
      if (error instanceof ApiError) return
      throw error
    }
  }

  webSearch() {
    return searchView(this.rememberSearchKeys(readWebSearch(this.home)))
  }

  updateWebSearch(update: WebSearchUpdate) {
    return this.serialize(async () => searchView(this.rememberSearchKeys(await saveWebSearch(this.home, update))))
  }

  magpieStatus(): MagpieStatus {
    return buildMagpieStatus(this.config.providers, this.keys, this.magpieCatalog)
  }

  async refreshMagpie(): Promise<MagpieStatus> {
    this.magpieCatalog = await refreshMagpieCatalog(this.config.providers, this.keys, this.redact)
    return this.magpieStatus()
  }

  magpieRoute(
    session: string,
    options: { after?: number; wait?: number; signal?: AbortSignal },
  ): Promise<MagpieRouteResponse> {
    return fetchMagpieRoute(this.config.providers, this.keys, { session, ...options })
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
    if (magpieCredential(providers, this.keys).auth !== 'missing') {
      for (const model of this.magpieCatalog.models) {
        const id = `${magpieProvider}/${model.id}`
        if (!models.has(id))
          models.set(id, {
            provider: magpieProvider,
            id: model.id,
            ...(model.contextWindow ? { contextWindow: model.contextWindow } : {}),
          })
      }
    }
    const configured = Object.entries(providers).flatMap(([provider, { modelId }]) =>
      modelId ? [{ provider, id: modelId }] : [],
    )
    for (const model of [...this.config.models, ...configured, defaultModel, compactionModel]) {
      if (!model) continue
      const { apiKey, authToken } = credentials(model.provider, providers, this.keys)
      if (model.provider !== this.provider?.id && !apiKey && !authToken) continue
      const id = `${model.provider}/${model.id}`
      if (!models.has(id)) models.set(id, model)
    }
    const credentialStatus: Record<string, CredentialSource> = {}
    const candidates = new Set([
      magpieProvider,
      defaultModel.provider,
      compactionModel?.provider,
      ...builtinProviders,
      ...Object.keys(providers),
      ...Object.keys(this.keys),
    ])
    for (const name of candidates) {
      if (!name) continue
      if (name === magpieProvider) {
        const { auth } = magpieCredential(providers, this.keys)
        if (auth === 'env' || auth === 'file') credentialStatus[name] = auth
        continue
      }
      const env = credentials(name, providers, {})
      if (env.apiKey || env.authToken) credentialStatus[name] = 'env'
      else if (this.keys[name]) credentialStatus[name] = 'file'
    }
    return settingsSchema.parse({
      defaultModel,
      providers,
      approvalMode,
      compactionThreshold,
      compactionModel,
      models: [...models.values()],
      contextWindow: contextWindowFor(this.config),
      credentials: credentialStatus,
    })
  }

  private serialize<T>(write: () => Promise<T>) {
    const result = this.writing.then(write)
    // A failed write is returned to its caller and must not block later updates.
    this.writing = result.then(
      () => undefined,
      () => undefined,
    )
    return result
  }

  private personas() {
    try {
      return personasSchema.parse(readPrivateJson(join(this.home, 'bot-personas.json')))
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return []
      throw new ApiError('conflict', 'Expected a valid, private bot-personas.json file.')
    }
  }

  private checkPersona(persona: BotPersona) {
    if (Object.values(persona).some((value) => this.redact(value) !== value))
      throw new ApiError('bad_request', 'Remove credentials from the bot persona.')
    return persona
  }

  persona(bot: string) {
    const entry = this.personas().find((item) => item.bot === bot)
    return this.checkPersona(entry?.persona ?? emptyPersona)
  }

  setPersona(bot: string, persona: BotPersona) {
    return this.serialize(async () => {
      this.checkPersona(persona)
      const entries = this.personas().filter((item) => item.bot !== bot)
      if (Object.values(persona).some(Boolean)) {
        await workspace(this.home, undefined, bot)
        entries.push({ bot, persona })
      }
      await writeFileAtomic(join(this.home, 'bot-personas.json'), `${JSON.stringify(entries, null, 2)}\n`)
      return persona
    })
  }

  update(patch: SettingsUpdate) {
    return this.serialize(async () => {
      const current = readAgentConfig(this.home)
      const next = { ...current, ...patch }
      if (patch.providers) {
        for (const [name, provider] of Object.entries(patch.providers)) {
          if (!this.keys[name]) continue
          if (providerOrigin(name, current.providers?.[name]) !== providerOrigin(name, provider))
            throw new ApiError('conflict', 'Remove the saved key before changing the provider host.')
        }
        next.providers = { ...current.providers, ...patch.providers }
      }
      if (patch.contextWindow !== undefined && typeof current.contextWindow === 'object')
        next.contextWindow = { ...current.contextWindow, default: patch.contextWindow }
      if (next.compactionModel === null) delete next.compactionModel
      const config = agentSettings(this.home, configSchema.parse(next))
      await writeFileAtomic(join(this.home, 'config.json'), `${JSON.stringify(next, null, 2)}\n`)
      this.config = config
      this.filter = this.redactor()
      return this.view()
    })
  }

  setCredential(provider: string, apiKey: string | null, baseURL?: string): Promise<Settings> {
    return this.serialize(async () => {
      // Another settings tab may have changed the destination between the two saves.
      if (baseURL && baseURL !== this.config.providers[provider]?.baseURL)
        throw new ApiError('conflict', 'The provider address changed. Reload Settings and try again.')
      const current = readAuth(this.home)
      const next = { ...current }
      if (apiKey === null) delete next[provider]
      else next[provider] = apiKey
      await writeFileAtomic(join(this.home, 'auth.json'), `${JSON.stringify(next, null, 2)}\n`, 0o600)
      this.keys = next
      if (apiKey !== null) this.secrets.add(apiKey)
      this.filter = this.redactor()
      return this.view()
    })
  }

  options(store: SessionStore) {
    const { model, bot } = store.meta
    const { compactionModel, compactionThreshold } = this.config
    // History must open even when the provider has no credentials yet.
    const providerFor = (ref: ModelRef): Provider =>
      this.provider ?? {
        id: ref.provider,
        listModels: () => [ref],
        stream: (req) =>
          createProvider({
            model: ref,
            sessionDir: store.dir,
            providers: this.config.providers,
            keys: this.keys,
            sessionId: store.meta.id,
          }).stream(req),
      }
    const summary = compactionModel?.provider === model.provider ? compactionModel : undefined
    return {
      provider: providerFor(model),
      getWebSearch: () => {
        const config = this.optionalSearch()
        if (!config?.provider) return
        const key = searchKey(config, config.provider)
        if (key) return webSearchTool(config.provider, key, this.redact)
      },
      getPersona: () => {
        if (!bot) return
        try {
          return this.persona(bot)
        } catch (error) {
          // Let the turn record the user's message before reporting a configuration error.
          if (error instanceof ApiError) return error
          throw error
        }
      },
      contextWindow: contextWindowFor(this.config, model),
      compactionThreshold,
      compactionModel: summary,
      compactionProvider: summary && providerFor(summary),
      pricing: this.config.pricing,
      maxCostUsd: this.config.maxCostUsd,
      runLimits: this.config.runLimits,
      shellAccess: shellAccessFor(this.config.workspaceShell, store.meta.cwd),
    }
  }
}
