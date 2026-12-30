import { readFile, realpath } from 'node:fs/promises'
import { join, sep } from 'node:path'
import {
  APICallError,
  type AssistantContent,
  jsonSchema,
  type LanguageModel,
  type ModelMessage,
  streamText,
  type ToolContent,
  type ToolSet,
  type UserContent,
} from 'ai'
import { z } from 'zod'
import {
  type ModelRef,
  type ModelRequest,
  type ModelStreamEvent,
  type Provider,
  type ProviderData,
  ProviderError,
} from '../types'

const options = z.record(z.string(), z.record(z.string(), z.json())).optional()
const cache = { anthropic: { cacheControl: { type: 'ephemeral' } } }

export async function toModelMessages(req: ModelRequest, sessionDir: string): Promise<ModelMessage[]> {
  const messages: ModelMessage[] = []
  for (const [index, message] of req.messages.entries()) {
    const providerOptions = req.cacheHints?.messagesAt?.includes(index) ? cache : undefined
    if (message.role === 'assistant') {
      const content: AssistantContent = []
      for (const part of message.parts) {
        switch (part.type) {
          case 'text':
            content.push(part)
            break
          case 'reasoning':
            content.push({ type: 'reasoning', text: part.text, providerOptions: options.parse(part.providerData) })
            break
          case 'tool_call':
            content.push({
              type: 'tool-call',
              toolCallId: part.callId,
              toolName: part.name,
              input: part.input,
              providerOptions: options.parse(part.providerData),
            })
            break
          default:
            throw new Error('Unexpected assistant part')
        }
      }
      messages.push({ role: 'assistant', content, providerOptions })
      continue
    }
    const results: ToolContent = []
    const content: UserContent = []
    for (const part of message.parts) {
      switch (part.type) {
        case 'tool_result':
          results.push({
            type: 'tool-result',
            toolCallId: part.callId,
            toolName: part.name,
            output: { type: part.isError ? 'error-text' : 'text', value: part.output },
            providerOptions: options.parse(part.providerData),
          })
          break
        case 'text':
          content.push(part)
          break
        case 'image': {
          const file = await realpath(join(sessionDir, part.path))
          const root = join(await realpath(sessionDir), 'attachments')
          if (!file.startsWith(root + sep)) throw new Error('Invalid attachment path')
          content.push({ type: 'image', image: await readFile(file), mediaType: part.mediaType })
          break
        }
        default:
          throw new Error('Unexpected user part')
      }
    }
    if (results.length)
      messages.push({ role: 'tool', content: results, providerOptions: content.length ? undefined : providerOptions })
    if (content.length) messages.push({ role: 'user', content, providerOptions })
  }
  return messages
}

function retryAfter(header?: string) {
  if (!header) return undefined
  const ms = Number.isFinite(Number(header)) ? Number(header) * 1000 : Date.parse(header) - Date.now()
  return Number.isFinite(ms) ? Math.max(0, ms) : undefined
}

export function providerError(err: unknown): ProviderError {
  if (err instanceof ProviderError) return err
  const api = APICallError.isInstance(err) ? err : undefined
  const status = api?.statusCode
  const message = err instanceof Error ? err.message : ''
  const retryable =
    status !== undefined
      ? [408, 409, 425, 429].includes(status) || status >= 500
      : api?.isRetryable === true ||
        /ECONNRESET|fetch failed|timed? ?out|timeout|network|connection (?:closed|reset)/i.test(message)
  // Provider error bodies can contain prompts or credentials. Only expose the category.
  const reason =
    status === 400 && /reasoning|thinking|signature|encrypted/i.test(`${message} ${api?.responseBody}`)
      ? 'The model rejected reasoning metadata.'
      : status
        ? `The model request failed (HTTP ${status}).`
        : retryable
          ? 'The model connection failed.'
          : 'The model request failed. Check the model and provider configuration.'
  return new ProviderError(reason, {
    status,
    retryable,
    retryAfterMs: retryAfter(api?.responseHeaders?.['retry-after']),
  })
}

export function aiSdkProvider(
  ref: ModelRef,
  model: LanguageModel,
  sessionDir: string,
  defaultMaxTokens?: number,
): Provider {
  return {
    id: ref.provider,
    listModels: () => [ref],
    async *stream(req): AsyncGenerator<ModelStreamEvent> {
      const tools: ToolSet = {}
      for (const [i, tool] of req.tools.entries()) {
        tools[tool.name] = {
          description: tool.description,
          inputSchema: jsonSchema(tool.parameters),
          providerOptions: req.cacheHints?.tools && i === req.tools.length - 1 ? cache : undefined,
        }
      }
      const messages = await toModelMessages(req, sessionDir)
      const result = streamText({
        model,
        tools,
        messages,
        system: { role: 'system', content: req.system, providerOptions: req.cacheHints?.system ? cache : undefined },
        abortSignal: req.signal,
        maxOutputTokens: req.maxTokens ?? defaultMaxTokens,
        maxRetries: 0,
        streamRetries: 0,
        onError: () => undefined,
      })
      const reasoning = new Map<string, ProviderData>()
      try {
        for await (const part of result.stream) {
          switch (part.type) {
            case 'text-delta':
              yield { type: 'text_delta', text: part.text }
              break
            case 'reasoning-start':
            case 'reasoning-delta':
              // Anthropic puts the signature on an empty delta before the block ends.
              if (part.providerMetadata) reasoning.set(part.id, part.providerMetadata)
              if (part.type === 'reasoning-delta' && part.text) yield { type: 'reasoning_delta', text: part.text }
              break
            case 'reasoning-end':
              yield { type: 'reasoning_end', providerData: part.providerMetadata ?? reasoning.get(part.id) }
              reasoning.delete(part.id)
              break
            case 'tool-call':
              yield {
                type: 'tool_call',
                callId: part.toolCallId,
                name: part.toolName,
                input: part.input,
                providerData: part.providerMetadata,
              }
              break
            case 'error':
              throw providerError(part.error)
            case 'abort':
              req.signal.throwIfAborted()
              throw new ProviderError('The model stream aborted.', { retryable: false })
            case 'finish': {
              const { inputTokens, outputTokens, inputTokenDetails } = part.totalUsage
              yield {
                type: 'usage',
                usage: {
                  inputTokens: inputTokens ?? 0,
                  outputTokens: outputTokens ?? 0,
                  cachedTokens: inputTokenDetails.cacheReadTokens,
                  cacheWriteTokens: inputTokenDetails.cacheWriteTokens,
                },
              }
              const reason = part.finishReason
              if (reason === 'error') throw new ProviderError('The model reported an error.', { retryable: false })
              yield {
                type: 'done',
                stopReason:
                  reason === 'tool-calls'
                    ? 'tool_use'
                    : reason === 'length'
                      ? 'max_tokens'
                      : reason === 'content-filter'
                        ? 'refusal'
                        : 'end_turn',
              }
              return
            }
          }
        }
      } catch (err) {
        req.signal.throwIfAborted()
        throw providerError(err)
      }
    },
  }
}
