import { isAbsolute } from 'node:path'
import { createAnthropic } from '@ai-sdk/anthropic'
import { createOpenAI } from '@ai-sdk/openai'
import { z } from 'zod'
import { builtinProviders, magpieProvider, providerUrlSchema, settingsSchema } from '../../shared/protocol'
import { runLimitsSchema } from '../governance'
import { pricingTableSchema } from '../pricing'
import { shellAccessSchema } from '../sandbox'
import type { ModelRef, Provider } from '../types'
import { aiSdkProvider } from './ai-sdk'
import { magpieBaseUrl, magpieCredential, magpieProtocol } from './magpie'

export const DEFAULT_MODEL: ModelRef = { provider: 'deepseek', id: 'deepseek-flash' }
export const DEFAULT_DEEPSEEK_BASE_URL = 'https://api.deepseek.com/anthropic/v1'
export const DEFAULT_DEEPSEEK_OPENAI_BASE_URL = 'https://api.deepseek.com'
export const DEFAULT_ANTHROPIC_BASE_URL = 'https://api.anthropic.com'
export const DEFAULT_OPENAI_BASE_URL = 'https://api.openai.com/v1'
export const DEFAULT_DEEPSEEK_CONTEXT_WINDOW = 1_000_000
const DEFAULT_DEEPSEEK_MAX_TOKENS = 32_768

export const configSchema = z.looseObject({
  ...settingsSchema.omit({ credentials: true }).partial().shape,
  contextWindow: z.union([z.int().positive(), z.record(z.string(), z.int().positive())]).optional(),
  pricing: pricingTableSchema.optional(),
  maxCostUsd: z.number().finite().positive().optional(),
  runLimits: runLimitsSchema.optional(),
  workspaceShell: z
    .record(z.string().refine(isAbsolute, 'Expected an absolute workspace path'), shellAccessSchema)
    .optional(),
})
export type AgentConfig = z.infer<typeof configSchema>

const key = z.string().min(1).optional()
export function credentials(provider: string, providers: AgentConfig['providers'], keys: Record<string, string>) {
  if (provider === magpieProvider) {
    const { apiKey } = magpieCredential(providers, keys)
    return apiKey ? { apiKey } : {}
  }
  const config = providers?.[provider]
  const anthropic = provider === 'anthropic'
  const builtin = builtinProviders.includes(provider)
  if (!builtin && (!config?.compatible || !config.baseURL)) return {}
  // A third-party host must never inherit a built-in provider's credentials.
  const envName = config?.apiKeyEnv ?? (builtin ? `${provider.toUpperCase()}_API_KEY` : undefined)
  const envKey = key.parse((envName && process.env[envName]) || undefined)
  const authToken =
    anthropic && !envKey && !config?.apiKeyEnv && !config?.baseURL
      ? key.parse(process.env.ANTHROPIC_AUTH_TOKEN || undefined)
      : undefined
  return { apiKey: envKey ?? (authToken ? undefined : keys[provider]), authToken }
}

export function createProvider({
  model,
  sessionDir,
  providers,
  keys = {},
  sessionId,
}: {
  model: ModelRef
  sessionDir: string
  providers?: AgentConfig['providers']
  keys?: Record<string, string>
  sessionId?: string
}): Provider {
  const config = providers?.[model.provider]
  const { apiKey, authToken } = credentials(model.provider, providers, keys)
  if (model.provider === magpieProvider) {
    if (!apiKey) throw new Error('Set the Magpie API key or use a loopback gateway before starting.')
    const baseURL = `${magpieBaseUrl(providers)}/v1`
    const options = {
      apiKey,
      baseURL,
      fetch: Object.assign(
        (url: RequestInfo | URL, init?: RequestInit) => {
          const headers = new Headers(init?.headers)
          if (sessionId) headers.set('X-Magpie-Session', sessionId)
          return fetch(url, { ...init, headers, redirect: 'error' })
        },
        { preconnect: fetch.preconnect },
      ),
    }
    const compatible = magpieProtocol(providers)
    if (compatible === 'anthropic') {
      return aiSdkProvider(model, createAnthropic(options)(model.id), sessionDir)
    }
    const openai = createOpenAI(options)
    return aiSdkProvider(model, compatible === 'openai' ? openai.chat(model.id) : openai(model.id), sessionDir)
  }
  if (!builtinProviders.includes(model.provider)) {
    if (!config?.baseURL || !config.compatible) throw new Error('Set the provider protocol and base URL in Settings.')
    if (!apiKey) throw new Error('Set the API key for this provider in Settings.')
    // A redirect could forward the key or the conversation to a different service.
    const options = {
      apiKey,
      baseURL: config.baseURL.replace(/\/+$/, ''),
      fetch: Object.assign((url: RequestInfo | URL, init?: RequestInit) => fetch(url, { ...init, redirect: 'error' }), {
        preconnect: fetch.preconnect,
      }),
    }
    if (config.compatible === 'anthropic') {
      return aiSdkProvider(model, createAnthropic(options)(model.id), sessionDir)
    }
    const openai = createOpenAI(options)
    return aiSdkProvider(model, config.compatible === 'openai' ? openai.chat(model.id) : openai(model.id), sessionDir)
  }
  if (model.provider === 'anthropic') {
    if (!apiKey && !authToken) throw new Error('Set the configured Anthropic API key before starting.')
    let baseURL = config?.baseURL ?? providerUrlSchema.optional().parse(process.env.ANTHROPIC_BASE_URL)
    // Anthropic clients use a service root, but the SDK appends only /messages.
    if (!config?.baseURL && baseURL && !/\/v1\/?$/.test(baseURL)) baseURL = `${baseURL.replace(/\/+$/, '')}/v1`
    const anthropic = createAnthropic({ apiKey, authToken, baseURL })
    return aiSdkProvider(model, anthropic(model.id), sessionDir)
  }
  if (model.provider === 'deepseek' && config?.compatible !== 'openai') {
    if (!apiKey) throw new Error('Set the configured DeepSeek API key before starting.')
    let baseURL =
      config?.baseURL ?? providerUrlSchema.optional().parse(process.env.DEEPSEEK_BASE_URL) ?? DEFAULT_DEEPSEEK_BASE_URL
    // DeepSeek docs show https://api.deepseek.com/anthropic, whereas @ai-sdk/anthropic appends only /messages.
    if ((!config?.baseURL && !/\/v1\/?$/.test(baseURL)) || (config?.baseURL && /\/anthropic\/?$/.test(baseURL))) {
      baseURL = `${baseURL.replace(/\/+$/, '')}/v1`
    }
    const deepseek = createAnthropic({ apiKey, baseURL })
    return aiSdkProvider(model, deepseek(model.id), sessionDir, DEFAULT_DEEPSEEK_MAX_TOKENS)
  }
  if (!apiKey) {
    throw new Error(
      model.provider === 'deepseek'
        ? 'Set the configured DeepSeek API key before starting.'
        : 'Set the configured OpenAI API key before starting.',
    )
  }
  const baseURL =
    config?.baseURL ??
    (model.provider === 'deepseek'
      ? DEFAULT_DEEPSEEK_OPENAI_BASE_URL
      : providerUrlSchema.optional().parse(process.env.OPENAI_BASE_URL))
  const openai = createOpenAI({ apiKey, baseURL })
  return aiSdkProvider(model, config?.compatible ? openai.chat(model.id) : openai(model.id), sessionDir)
}
