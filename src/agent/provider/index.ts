import { createAnthropic } from '@ai-sdk/anthropic'
import { createOpenAI } from '@ai-sdk/openai'
import { z } from 'zod'
import { providerUrlSchema, settingsSchema } from '../../shared/protocol'
import type { ModelRef, Provider } from '../types'
import { aiSdkProvider } from './ai-sdk'

export const configSchema = z.looseObject({
  ...settingsSchema.partial().shape,
  contextWindow: z.union([z.int().positive(), z.record(z.string(), z.int().positive())]).optional(),
})
export type AgentConfig = z.infer<typeof configSchema>

const key = z.string().min(1).optional()
export function credentials(provider: string, providers: AgentConfig['providers'], keys: Record<string, string>) {
  const config = providers?.[provider]
  const anthropic = provider === 'anthropic'
  if (!anthropic && provider !== 'openai' && !config?.compatible) return {}
  const envName = config?.apiKeyEnv ?? (anthropic ? 'ANTHROPIC_API_KEY' : 'OPENAI_API_KEY')
  const envKey = key.parse(process.env[envName] || undefined)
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
}: {
  model: ModelRef
  sessionDir: string
  providers?: AgentConfig['providers']
  keys?: Record<string, string>
}): Provider {
  const config = providers?.[model.provider]
  const { apiKey, authToken } = credentials(model.provider, providers, keys)
  if (model.provider === 'anthropic') {
    if (!apiKey && !authToken) throw new Error('Set the configured Anthropic API key before starting.')
    let baseURL = config?.baseURL ?? providerUrlSchema.optional().parse(process.env.ANTHROPIC_BASE_URL)
    // Anthropic clients use a service root, but the SDK appends only /messages.
    if (!config?.baseURL && baseURL && !/\/v1\/?$/.test(baseURL)) baseURL = `${baseURL.replace(/\/+$/, '')}/v1`
    const anthropic = createAnthropic({ apiKey, authToken, baseURL })
    return aiSdkProvider(model, anthropic(model.id), sessionDir)
  }
  if (model.provider === 'openai' || config?.compatible === 'openai') {
    if (!apiKey) throw new Error('Set the configured OpenAI API key before starting.')
    const baseURL = config?.baseURL ?? providerUrlSchema.optional().parse(process.env.OPENAI_BASE_URL)
    const openai = createOpenAI({ apiKey, baseURL })
    return aiSdkProvider(model, config?.compatible ? openai.chat(model.id) : openai(model.id), sessionDir)
  }
  throw new Error('Unknown model provider. Configure an OpenAI-compatible provider or use anthropic or openai.')
}
