import type { ModelRequest, ModelStreamEvent, Provider, ProviderData, ToolCall, Usage } from '../src/agent/types'

interface Step {
  text?: string
  reasoning?: string
  providerData?: ProviderData
  toolCalls?: (Pick<ToolCall, 'name' | 'input'> & Partial<Pick<ToolCall, 'callId' | 'providerData'>>)[]
  usage?: Usage
  events?: ModelStreamEvent[]
  wait?: Promise<unknown>
  error?: Error
}

export function scriptedProvider(steps: Step[]) {
  const requests: ModelRequest[] = []
  let id = 0
  const provider: Provider = {
    id: 'fake',
    listModels: () => [{ provider: 'fake', id: 'scripted' }],
    async *stream(req) {
      const step = steps[requests.length]
      requests.push({ ...req, messages: structuredClone(req.messages) })
      if (!step) throw new Error('FakeProvider script exhausted')
      if (step.reasoning !== undefined) {
        yield { type: 'reasoning_delta', text: step.reasoning }
        yield { type: 'reasoning_end', providerData: step.providerData }
      }
      if (step.text) yield { type: 'text_delta', text: step.text }
      for (const call of step.toolCalls ?? []) yield { type: 'tool_call', callId: `call-${++id}`, ...call }
      if (step.usage) yield { type: 'usage', usage: step.usage }
      if (step.wait) await step.wait
      if (step.error) throw step.error
      if (step.events) {
        yield* step.events
        return
      }
      yield { type: 'done', stopReason: step.toolCalls?.length ? 'tool_use' : 'end_turn' }
    },
  }
  return { ...provider, requests }
}
