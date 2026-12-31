import { expect, test } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { createAnthropic } from '@ai-sdk/anthropic'
import { createOpenAI } from '@ai-sdk/openai'
import { APICallError } from 'ai'
import { z } from 'zod'
import { createProvider, DEFAULT_MODEL } from '../../src/agent/provider'
import { aiSdkProvider, providerError, toModelMessages } from '../../src/agent/provider/ai-sdk'
import { TOOLS, toolJsonSchemas } from '../../src/agent/tools/registry'
import type { ModelRequest } from '../../src/agent/types'
import { providerProtocol } from '../../src/shared/protocol'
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

test('custom protocols stream from the selected host using only their own key and preserve nested model IDs', async () => {
  using f = fixture()
  const model = { provider: 'gateway', id: 'team/chat' }
  const baseURL = 'https://models.invalid/proxy/v1'
  const keys = { gateway: randomUUID() }
  const paths = { openai: '/chat/completions', 'openai-responses': '/responses', anthropic: '/messages' }
  const item = { id: 'msg1', type: 'message' }
  const usage = { input_tokens: 5, output_tokens: 2, total_tokens: 7 }
  const streams = {
    openai: [
      {
        choices: [{ index: 0, delta: { role: 'assistant', content: 'OK' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
      },
    ],
    'openai-responses': [
      { type: 'response.created', response: { id: 'r1', model: model.id, created_at: 1 } },
      { type: 'response.output_item.added', output_index: 0, item },
      { type: 'response.output_text.delta', item_id: item.id, output_index: 0, delta: 'OK' },
      { type: 'response.output_item.done', output_index: 0, item },
      { type: 'response.completed', response: { usage } },
    ],
    anthropic: [
      { type: 'message_start', message: { ...item, role: 'assistant', content: [], model: model.id, usage } },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'OK' } },
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 2 } },
      { type: 'message_stop' },
    ],
  }
  const previous = globalThis.fetch
  const previousKey = process.env.OPENAI_API_KEY
  process.env.OPENAI_API_KEY = randomUUID()
  try {
    for (const compatible of providerProtocol.options) {
      const providers = { gateway: { compatible, baseURL: `${baseURL}/` } }
      const options = { model, providers, sessionDir: f.sessionDir }
      expect(() => createProvider(options)).toThrow(/API key/)
      expect(() => createProvider({ ...options, providers: { gateway: { compatible } }, keys })).toThrow(/base URL/)
      const calls: string[] = []
      globalThis.fetch = Object.assign(
        async (url: RequestInfo | URL, init?: RequestInit) => {
          calls.push(String(url))
          const headers = new Headers(init?.headers)
          const anthropic = compatible === 'anthropic'
          expect(headers.get('authorization')).toBe(anthropic ? null : `Bearer ${keys.gateway}`)
          expect(headers.get('x-api-key')).toBe(anthropic ? keys.gateway : null)
          expect(init?.redirect).toBe('error')
          expect(JSON.parse(String(init?.body))).toMatchObject({
            model: model.id,
            stream: true,
            tools: expect.any(Array),
          })
          const sse = streams[compatible].map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join('')
          return new Response(sse, { headers: { 'content-type': 'text/event-stream' } })
        },
        { preconnect: () => undefined },
      )
      const provider = createProvider({ ...options, keys })
      expect(await Array.fromAsync(provider.stream({ ...request(), maxTokens: 1024 }))).toMatchObject([
        { type: 'text_delta', text: 'OK' },
        { type: 'usage', usage: { inputTokens: 5, outputTokens: 2 } },
        { type: 'done', stopReason: 'end_turn' },
      ])
      expect(calls).toEqual([baseURL + paths[compatible]])
    }
  } finally {
    globalThis.fetch = previous
    if (previousKey === undefined) delete process.env.OPENAI_API_KEY
    else process.env.OPENAI_API_KEY = previousKey
  }
})

test('DeepSeek Flash defaults to the Anthropic-compatible endpoint and preserves thinking across tools', async () => {
  using f = fixture()
  const previous = globalThis.fetch
  const originalKey = process.env.DEEPSEEK_API_KEY
  const originalBase = process.env.DEEPSEEK_BASE_URL
  const secret = crypto.randomUUID()
  const calls: { url: string; apiKey: string | null; body: Record<string, unknown> }[] = []
  const messageStart = {
    type: 'message_start',
    message: {
      id: 'ds1',
      role: 'assistant',
      type: 'message',
      content: [],
      model: 'deepseek-flash',
      usage: { input_tokens: 4, output_tokens: 0 },
    },
  }
  const firstEvents = [
    messageStart,
    { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'inspect' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'ds-sig' } },
    { type: 'content_block_stop', index: 0 },
    {
      type: 'content_block_start',
      index: 1,
      content_block: { type: 'tool_use', id: 'call1', name: 'read', input: {} },
    },
    { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"path":"a.txt"}' } },
    { type: 'content_block_stop', index: 1 },
    { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 6 } },
    { type: 'message_stop' },
  ]
  const secondEvents = [
    messageStart,
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Done' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 2 } },
    { type: 'message_stop' },
  ]
  const sse = (items: { type: string }[]) =>
    new Response(items.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''), {
      headers: { 'content-type': 'text/event-stream' },
    })
  delete process.env.DEEPSEEK_BASE_URL
  process.env.DEEPSEEK_API_KEY = secret
  globalThis.fetch = Object.assign(
    async (url: RequestInfo | URL, init?: RequestInit) => {
      calls.push({
        url: String(url),
        apiKey: new Headers(init?.headers).get('x-api-key'),
        body: JSON.parse(String(init?.body)),
      })
      return sse(calls.length === 1 ? firstEvents : secondEvents)
    },
    { preconnect: () => undefined },
  )
  try {
    f.input.model = DEFAULT_MODEL
    f.input.provider = createProvider({ model: DEFAULT_MODEL, sessionDir: f.sessionDir })
    await Bun.write(`${f.cwd}/a.txt`, 'hello')
    expect(await f.run()).toMatchObject({
      status: 'done',
      commands: 1,
      failures: 0,
      usage: { inputTokens: 8, outputTokens: 8 },
    })
    expect(calls).toHaveLength(2)
    expect(calls[0]?.url).toBe('https://api.deepseek.com/anthropic/v1/messages')
    expect(calls[0]?.apiKey).toBe(secret)
    expect(calls[0]?.body).toMatchObject({ model: 'deepseek-flash', max_tokens: 32_768 })
    expect(calls[1]?.body).toMatchObject({
      messages: [
        { role: 'user' },
        {
          role: 'assistant',
          content: [
            { type: 'thinking', thinking: 'inspect', signature: 'ds-sig' },
            { type: 'tool_use', id: 'call1', name: 'read', input: { path: 'a.txt' } },
          ],
        },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'call1', content: '     1\thello' }] },
      ],
    })
    expect(f.events.filter((e) => e.type === 'reasoning')).toMatchObject([{ delta: 'inspect' }])
    expect(JSON.stringify(f.events)).not.toContain('ds-sig')
  } finally {
    globalThis.fetch = previous
    if (originalKey === undefined) delete process.env.DEEPSEEK_API_KEY
    else process.env.DEEPSEEK_API_KEY = originalKey
    if (originalBase === undefined) delete process.env.DEEPSEEK_BASE_URL
    else process.env.DEEPSEEK_BASE_URL = originalBase
  }
})

test('DeepSeek supports DEEPSEEK_BASE_URL normalization, auth.json fallback and missing-key errors', async () => {
  using f = fixture()
  const previous = globalThis.fetch
  const originalKey = process.env.DEEPSEEK_API_KEY
  const originalBase = process.env.DEEPSEEK_BASE_URL
  const secret = crypto.randomUUID()
  const urls: { url: string; apiKey: string | null }[] = []
  const stream = [
    {
      type: 'message_start',
      message: {
        id: 'ds2',
        role: 'assistant',
        type: 'message',
        content: [],
        model: 'deepseek-flash',
        usage: { input_tokens: 1, output_tokens: 0 },
      },
    },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Ok' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } },
    { type: 'message_stop' },
  ]
  globalThis.fetch = Object.assign(
    async (url: RequestInfo | URL, init?: RequestInit) => {
      urls.push({ url: String(url), apiKey: new Headers(init?.headers).get('x-api-key') })
      return new Response(stream.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''), {
        headers: { 'content-type': 'text/event-stream' },
      })
    },
    { preconnect: () => undefined },
  )
  try {
    delete process.env.DEEPSEEK_API_KEY
    delete process.env.DEEPSEEK_BASE_URL
    expect(() => createProvider({ model: DEFAULT_MODEL, sessionDir: f.sessionDir })).toThrow(/DeepSeek API key/i)
    for (const root of ['https://example.invalid/anthropic', 'https://example.invalid/anthropic/v1/']) {
      process.env.DEEPSEEK_BASE_URL = root
      const provider = createProvider({ model: DEFAULT_MODEL, sessionDir: f.sessionDir, keys: { deepseek: secret } })
      expect(await Array.fromAsync(provider.stream(request()))).toMatchObject([
        { type: 'text_delta', text: 'Ok' },
        { type: 'usage' },
        { type: 'done', stopReason: 'end_turn' },
      ])
    }
    expect(urls).toEqual([
      { url: 'https://example.invalid/anthropic/v1/messages', apiKey: secret },
      { url: 'https://example.invalid/anthropic/v1/messages', apiKey: secret },
    ])
  } finally {
    globalThis.fetch = previous
    if (originalKey === undefined) delete process.env.DEEPSEEK_API_KEY
    else process.env.DEEPSEEK_API_KEY = originalKey
    if (originalBase === undefined) delete process.env.DEEPSEEK_BASE_URL
    else process.env.DEEPSEEK_BASE_URL = originalBase
  }
})

test('DeepSeek explicit OpenAI-compatible override uses chat completions and bearer auth', async () => {
  using f = fixture()
  const previous = globalThis.fetch
  const originalKey = process.env.DEEPSEEK_API_KEY
  const secret = crypto.randomUUID()
  const calls: { url: string; authorization: string | null }[] = []
  process.env.DEEPSEEK_API_KEY = secret
  globalThis.fetch = Object.assign(
    async (url: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(url), authorization: new Headers(init?.headers).get('authorization') })
      const response = `${[
        { choices: [{ index: 0, delta: { role: 'assistant', content: 'Works' }, finish_reason: null }] },
        {
          choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
          usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
        },
      ]
        .map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`)
        .join('')}data: [DONE]\n\n`
      return new Response(response, { headers: { 'content-type': 'text/event-stream' } })
    },
    { preconnect: () => undefined },
  )
  try {
    const provider = createProvider({
      model: DEFAULT_MODEL,
      sessionDir: f.sessionDir,
      providers: { deepseek: { compatible: 'openai' } },
    })
    expect(await Array.fromAsync(provider.stream(request()))).toMatchObject([
      { type: 'text_delta', text: 'Works' },
      { type: 'usage', usage: { inputTokens: 5, outputTokens: 2 } },
      { type: 'done', stopReason: 'end_turn' },
    ])
    expect(calls).toEqual([{ url: 'https://api.deepseek.com/chat/completions', authorization: `Bearer ${secret}` }])
  } finally {
    globalThis.fetch = previous
    if (originalKey === undefined) delete process.env.DEEPSEEK_API_KEY
    else process.env.DEEPSEEK_API_KEY = originalKey
  }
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
