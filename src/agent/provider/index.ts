import { createAnthropic } from '@ai-sdk/anthropic'
import { createOpenAI } from '@ai-sdk/openai'
import { z } from 'zod'
import { approvalModeSchema, modelRefSchema } from '../../shared/protocol'
import type { ModelRef, Provider } from '../types'
import { aiSdkProvider } from './ai-sdk'

const httpURL = z.url({ protocol: /^https?$/ })
const providerConfig = z.strictObject({
  apiKeyEnv: z
    .string()
    .regex(/^[A-Za-z_][A-Za-z0-9_]*$/)
    .optional(),
  baseURL: httpURL.nullish(),
  compatible: z.literal('openai').optional(),
})
export const configSchema = z.object({
  defaultModel: modelRefSchema.optional(),
  providers: z.record(z.string(), providerConfig).optional(),
  approvalMode: approvalModeSchema.optional(),
  contextWindow: z.union([z.int().positive(), z.record(z.string(), z.int().positive())]).optional(),
})
export type AgentConfig = z.infer<typeof configSchema>

export function createProvider({
  model,
  sessionDir,
  providers,
}: {
  model: ModelRef
  sessionDir: string
  providers?: AgentConfig['providers']
}): Provider {
  const config = providers?.[model.provider]
  const key = (name: string) => z.string().min(1).optional().parse(process.env[name])
  if (model.provider === 'anthropic') {
    const apiKey = key(config?.apiKeyEnv ?? 'ANTHROPIC_API_KEY')
    const authToken = apiKey || config?.apiKeyEnv || config?.baseURL ? undefined : key('ANTHROPIC_AUTH_TOKEN')
    if (!apiKey && !authToken) throw new Error('Set the configured Anthropic API key before starting.')
    let baseURL = config?.baseURL ?? httpURL.optional().parse(process.env.ANTHROPIC_BASE_URL)
    // Anthropic clients use a service root, but the SDK appends only /messages.
    if (!config?.baseURL && baseURL && !/\/v1\/?$/.test(baseURL)) baseURL = `${baseURL.replace(/\/+$/, '')}/v1`
    const anthropic = createAnthropic({ apiKey, authToken, baseURL })
    return aiSdkProvider(model, anthropic(model.id), sessionDir)
  }
  if (model.provider === 'openai' || config?.compatible === 'openai') {
    const apiKey = key(config?.apiKeyEnv ?? 'OPENAI_API_KEY')
    if (!apiKey) throw new Error('Set the configured OpenAI API key before starting.')
    const baseURL = config?.baseURL ?? httpURL.optional().parse(process.env.OPENAI_BASE_URL)
    const openai = createOpenAI({ apiKey, baseURL })
    return aiSdkProvider(model, config?.compatible ? openai.chat(model.id) : openai(model.id), sessionDir)
  }
  throw new Error('Unknown model provider. Configure an OpenAI-compatible provider or use anthropic or openai.')
}
