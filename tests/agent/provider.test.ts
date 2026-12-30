import { expect, test } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { createAnthropic } from '@ai-sdk/anthropic'
import { createOpenAI } from '@ai-sdk/openai'
import { APICallError } from 'ai'
import { z } from 'zod'
import { aiSdkProvider, providerError, toModelMessages } from '../../src/agent/provider/ai-sdk'
import { TOOLS, toolJsonSchemas } from '../../src/agent/tools/registry'
import type { ModelRequest } from '../../src/agent/types'
import { fixture } from './fixture'

function request(): ModelRequest {
  return {
    messages: [{ role: 'user', parts: [{ type: 'text', text: 'please' }] }],
    system: 'system',
    tools: toolJsonSchemas(TOOLS),
    signal: new AbortController().signal,
  }
}

test('adapter forwards opaque metadata on reasoning, tool calls and tool results', async () => {
  const req = request()
  const providerData = { demo: { nested: [1, true, { text: 'abc' }] } }
  req.messages.push(
    {
      role: 'assistant',
      parts: [
        { type: 'reasoning', text: 'R', providerData },
        { type: 'tool_call', name: 'read', callId: 'c1', input: { path: 'a' }, providerData },
      ],
    },
    {
      role: 'user',
      parts: [{ type: 'tool_result', name: 'read', callId: 'c1', output: 'ok', isError: false, providerData }],
    },
  )
  const messages = await toModelMessages(req, '.')
  expect(messages.slice(1)).toMatchObject([
    {
      role: 'assistant',
      content: [
        { type: 'reasoning', providerOptions: providerData },
        { type: 'tool-call', providerOptions: providerData },
      ],
    },
    {
      role: 'tool',
      content: [{ type: 'tool-result', providerOptions: providerData, output: { type: 'text', value: 'ok' } }],
    },
  ])
})

test('Anthropic SDK carries thinking signatures across a real tool round trip with offline responses', async () => {
  using f = fixture()
  const bodies: unknown[] = []
  const events = [
    {
      type: 'message_start',
      message: {
        id: 'msg1',
        role: 'assistant',
        type: 'message',
        content: [],
        model: 'claude-sonnet-4-6',
        usage: { input_tokens: 3, output_tokens: 0 },
      },
    },
    { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'plan' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'opaque' } },
    { type: 'content_block_stop', index: 0 },
    {
      type: 'content_block_start',
      index: 1,
      content_block: { type: 'tool_use', id: 'tool1', name: 'read', input: {} },
    },
    { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"path":"a.txt"}' } },
    { type: 'content_block_stop', index: 1 },
    { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 5 } },
    { type: 'message_stop' },
  ]
  const anthropic = createAnthropic({
    apiKey: randomUUID(),
    fetch: Object.assign(
      async (_url: RequestInfo | URL, init?: RequestInit) => {
        bodies.push(JSON.parse(String(init?.body)))
        const response =
          bodies.length === 1
            ? events
            : [
                events[0],
                { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
                { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Done' } },
                { type: 'content_block_stop', index: 0 },
                { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 2 } },
                { type: 'message_stop' },
              ]
        return new Response(response.map((e) => `event: ${e?.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''), {
          headers: { 'content-type': 'text/event-stream' },
        })
      },
      { preconnect: () => undefined },
    ),
  })
  const ref = { provider: 'anthropic', id: 'claude-sonnet-4-6' }
  f.input.model = ref
  f.input.provider = aiSdkProvider(ref, anthropic(ref.id), f.sessionDir)
  await Bun.write(`${f.cwd}/a.txt`, 'example')
  expect(await f.run()).toMatchObject({
    status: 'done',
    commands: 1,
    failures: 0,
    usage: { inputTokens: 6, outputTokens: 7 },
  })
  expect(bodies).toHaveLength(2)
  const breakpoint = { cache_control: { type: 'ephemeral' } }
  for (const body of bodies) {
    const payload = z
      .object({
        system: z.array(z.unknown()),
        tools: z.array(z.unknown()),
        messages: z.array(z.object({ content: z.array(z.unknown()) })),
      })
      .parse(body)
    expect(JSON.stringify(body).match(/"cache_control":\{"type":"ephemeral"\}/g)).toHaveLength(3)
    expect(payload.system.at(-1)).toMatchObject(breakpoint)
    expect(payload.tools.at(-1)).toMatchObject(breakpoint)
    expect(payload.messages.at(-1)?.content.at(-1)).toMatchObject(breakpoint)
  }
  expect(bodies[1]).toMatchObject({
    messages: [
      { role: 'user' },
      {
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: 'plan', signature: 'opaque' },
          { type: 'tool_use', id: 'tool1', name: 'read', input: { path: 'a.txt' } },
        ],
      },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tool1', content: '     1\texample' }] },
    ],
  })
  expect(f.events.filter((e) => e.type === 'reasoning')).toMatchObject([{ delta: 'plan' }])
  expect(JSON.stringify(f.events)).not.toContain('opaque')
})

test('OpenAI-compatible stream and usage run entirely against an in-memory response', async () => {
  using f = fixture()
  const response = `${[
    { choices: [{ index: 0, delta: { role: 'assistant', content: 'Works' }, finish_reason: null }] },
    {
      choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
      usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
    },
  ]
    .map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`)
    .join('')}data: [DONE]\n\n`
  const openai = createOpenAI({
    apiKey: randomUUID(),
    fetch: Object.assign(async () => new Response(response, { headers: { 'content-type': 'text/event-stream' } }), {
      preconnect: () => undefined,
    }),
  })
  const provider = aiSdkProvider({ provider: 'local', id: 'demo' }, openai.chat('demo'), f.sessionDir)
  expect(await Array.fromAsync(provider.stream(request()))).toMatchObject([
    { type: 'text_delta', text: 'Works' },
    { type: 'usage', usage: { inputTokens: 5, outputTokens: 2 } },
    { type: 'done', stopReason: 'end_turn' },
  ])
})

test('retry classification and provider error redaction', () => {
  for (const status of [400, 401, 403, 408, 409, 425, 429, 500, 503]) {
    const err = providerError(
      new APICallError({
        message: 'sensitive body',
        statusCode: status,
        url: 'https://example.invalid',
        responseHeaders: { 'retry-after': '1.5' },
        requestBodyValues: {},
      }),
    )
    expect(err.opts.retryable).toBe(![400, 401, 403].includes(status))
    expect(err.opts.retryAfterMs).toBe(1500)
    expect(err.message).not.toContain('sensitive')
  }
  expect(providerError(new Error('fetch failed')).opts.retryable).toBe(true)
})
