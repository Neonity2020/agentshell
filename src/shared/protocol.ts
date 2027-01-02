import { z } from 'zod'

// Wire types shared by the agent engine, the server and the web UI (Spec §4.1). Everything that crosses a layer
// boundary is declared here and nowhere else.

export const localeSchema = z.enum(['en', 'zh-CN'])
export type Locale = z.infer<typeof localeSchema>

/** Every API error body carries one of these codes (Spec §9.4). */
const errorCode = z.enum([
  'bad_request',
  'unauthorized',
  'forbidden',
  'not_found',
  'conflict',
  'history_changed',
  'session_busy',
  'rate_limited',
  'internal',
])
export type ErrorCode = z.infer<typeof errorCode>
export const errorBodySchema = z.object({ error: z.object({ code: errorCode, message: z.string() }) })
export type ErrorBody = z.infer<typeof errorBodySchema>

/** GET /api/ping: the only unauthenticated route, and it reveals nothing but the version. */
export const pingSchema = z.object({ ok: z.literal(true), version: z.string().min(1) })
export type PingResponse = z.infer<typeof pingSchema>

export const builtinProviders: readonly string[] = ['deepseek', 'anthropic', 'openai']
export const magpieProvider = 'magpie'
export const providerProtocol = z.enum(['openai', 'openai-responses', 'anthropic'])
export const providerPaths = { openai: '/chat/completions', 'openai-responses': '/responses', anthropic: '/messages' }
const providerName = z
  .string()
  .trim()
  .min(1)
  .regex(/^[^\s/]+$/)
  .refine((name) => !Object.hasOwn(Object.prototype, name))
export const modelRefSchema = z.strictObject({ provider: providerName, id: z.string().trim().min(1) })
export type ModelRef = z.infer<typeof modelRefSchema>
const modelInfo = modelRefSchema.extend({ contextWindow: z.int().positive().optional() })
export type ModelInfo = z.infer<typeof modelInfo>
export const approvalModeSchema = z.enum(['ask', 'auto'])
export type ApprovalMode = z.infer<typeof approvalModeSchema>
export const providerUrlSchema = z.url({ protocol: /^https?$/ }).refine((value) => {
  const url = URL.parse(value)
  return url !== null && !url.username && !url.password && !/[?#]/.test(value)
})
export const customBaseUrlSchema = providerUrlSchema.refine((value) => {
  if (/[\s\\]/.test(value) || /^https?:\/\/@/i.test(value)) return false
  const path = URL.parse(value)?.pathname.replace(/\/+$/, '')
  return path !== undefined && !Object.values(providerPaths).some((suffix) => path.endsWith(suffix))
})
const providerConfig = z.strictObject({
  apiKeyEnv: z
    .string()
    .regex(/^[A-Za-z_][A-Za-z0-9_]*$/)
    .optional(),
  baseURL: providerUrlSchema.nullish(),
  compatible: providerProtocol.optional(),
  modelId: modelRefSchema.shape.id.optional(),
})
// Record parsing skips __proto__ before the key schema can reject it.
const providers = z
  .unknown()
  .refine((value) => !value || !Object.hasOwn(value, '__proto__'))
  .pipe(z.record(providerName, providerConfig))
  .refine((items) =>
    builtinProviders.every((name) => {
      const config = items[name]
      return !config?.modelId && (!config?.compatible || config.compatible === 'openai')
    }),
  )
  .refine((items) => {
    const config = items[magpieProvider]
    return !config?.modelId && (config?.baseURL == null || customBaseUrlSchema.safeParse(config.baseURL).success)
  })
export const credentialSourceSchema = z.enum(['env', 'file'])
export type CredentialSource = z.infer<typeof credentialSourceSchema>
export const searchProviderSchema = z.enum(['tavily', 'exa'])
export type SearchProvider = z.infer<typeof searchProviderSchema>
export const searchNames = { tavily: 'Tavily', exa: 'Exa' }
export const searchKeySchema = z
  .string()
  .trim()
  .regex(/^[!-~]{1,512}$/)
export const webSearchSettingsSchema = z.strictObject({
  provider: searchProviderSchema.nullable(),
  credentials: z.partialRecord(searchProviderSchema, credentialSourceSchema),
  saved: z.array(searchProviderSchema),
})
export type WebSearchSettings = z.infer<typeof webSearchSettingsSchema>
export const webSearchUpdateSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('enable'), provider: searchProviderSchema, apiKey: searchKeySchema.optional() }),
  z.strictObject({ action: z.literal('disable') }),
  z.strictObject({ action: z.literal('remove'), provider: searchProviderSchema }),
])
export type WebSearchUpdate = z.infer<typeof webSearchUpdateSchema>

export const magpieModelSchema = z.strictObject({
  id: z.string().min(1),
  displayName: z.string().optional(),
  ownedBy: z.string().optional(),
  contextWindow: z.int().positive().optional(),
  maxOutputTokens: z.int().positive().optional(),
  reasoning: z.boolean().optional(),
  reasoningLevels: z.array(z.string()).optional(),
  inputModalities: z.array(z.string()).optional(),
  outputModalities: z.array(z.string()).optional(),
  label: z.string().optional(),
  nativeEndpoints: z.array(z.string()).optional(),
  routeGroup: z.boolean(),
})
export type MagpieModel = z.infer<typeof magpieModelSchema>
export const magpieAuthSchema = z.enum(['env', 'file', 'local', 'missing'])
export type MagpieAuth = z.infer<typeof magpieAuthSchema>
export const magpieStatusSchema = z.strictObject({
  baseURL: z.string().min(1),
  compatible: providerProtocol,
  auth: magpieAuthSchema,
  reachable: z.boolean().optional(),
  version: z.string().optional(),
  checkedAt: z.int().nonnegative().optional(),
  error: z.string().optional(),
  models: z.array(magpieModelSchema),
})
export type MagpieStatus = z.infer<typeof magpieStatusSchema>
const magpieTrySchema = z.strictObject({
  model: z.string().optional(),
  account: z.string().optional(),
  status: z.string().optional(),
  fail: z.string().optional(),
  error: z.string().optional(),
})
export const magpieRouteSchema = z.strictObject({
  asked: z.string().optional(),
  group: z.string().optional(),
  rule: z.string().optional(),
  pick: z.string().optional(),
  model: z.string().optional(),
  effort: z.string().optional(),
  tries: z.array(magpieTrySchema).optional(),
  done: z.boolean().optional(),
  status: z.string().optional(),
  served: z.string().optional(),
})
export type MagpieRoute = z.infer<typeof magpieRouteSchema>
export const magpieRouteResponseSchema = z.strictObject({
  route: magpieRouteSchema.nullable(),
  seq: z.int().nonnegative(),
  session: z.string(),
})
export type MagpieRouteResponse = z.infer<typeof magpieRouteResponseSchema>
const queryCount = z.string().regex(/^\d+$/).transform(Number).pipe(z.int().nonnegative())
export const magpieRouteQuerySchema = z.strictObject({
  after: queryCount.optional(),
  wait: z
    .string()
    .regex(/^\d+(?:\.\d+)?$/)
    .transform(Number)
    .pipe(z.number().min(0).max(60))
    .optional(),
})

export function requiresFreshApproval(name: string) {
  return name === 'web_search' || name === 'memory' || name.startsWith('mcp__')
}

export const settingsSchema = z.strictObject({
  defaultModel: modelRefSchema,
  models: z.array(modelInfo),
  approvalMode: approvalModeSchema,
  contextWindow: z.int().positive(),
  compactionThreshold: z.number().positive().max(1),
  compactionModel: modelRefSchema.optional(),
  providers,
  credentials: z.record(providerName, credentialSourceSchema).optional(),
})
export type Settings = z.infer<typeof settingsSchema>
export const updateSettingsSchema = settingsSchema
  .omit({ credentials: true })
  .partial()
  .extend({
    compactionModel: modelRefSchema.nullish(),
    // Incomplete legacy providers must still load so the user can repair them.
    providers: providers
      .refine((items) =>
        Object.entries(items).every(
          ([name, config]) =>
            builtinProviders.includes(name) ||
            name === magpieProvider ||
            (config.compatible && customBaseUrlSchema.safeParse(config.baseURL).success),
        ),
      )
      .optional(),
  })
export type SettingsUpdate = z.infer<typeof updateSettingsSchema>
export const setCredentialSchema = z.strictObject({
  provider: providerName,
  apiKey: z.string().trim().min(1).max(512).nullable(),
  baseURL: customBaseUrlSchema.optional(),
})
export type SetCredentialInput = z.infer<typeof setCredentialSchema>
export const switchModelSchema = z.strictObject({ model: modelRefSchema })

const envName = z
  .string()
  .trim()
  .regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/)
  .refine((name) => !/^AGENTSHELL_/i.test(name))
const serverFields = {
  name: z
    .string()
    .trim()
    .regex(/^[a-zA-Z][a-zA-Z0-9-]{0,23}$/),
  enabled: z.boolean(),
}
const endpoint = z
  .string()
  .trim()
  .max(2048)
  .url()
  .refine((raw) => {
    const url = URL.parse(raw)
    if (!url || url.username || url.password || url.search || url.hash) return false
    return (
      url.protocol === 'https:' ||
      (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
    )
  })
export const mcpServerSchema = z.discriminatedUnion('transport', [
  z.strictObject({
    ...serverFields,
    transport: z.literal('stdio'),
    command: z
      .string()
      .trim()
      .min(1)
      .max(1024)
      .regex(/^[^\r\n\0]+$/),
    args: z
      .array(
        z
          .string()
          .max(4096)
          .regex(/^[^\0]*$/),
      )
      .max(64),
    env: z.array(envName).max(32),
  }),
  z.strictObject({
    ...serverFields,
    transport: z.literal('http'),
    url: endpoint,
    bearerEnv: envName.optional(),
  }),
])
export type McpServer = z.infer<typeof mcpServerSchema>
export const mcpTestSchema = z.strictObject({ tools: z.array(z.string()) })
export const skillMetadataSchema = z.object({
  name: z
    .string()
    .max(64)
    .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/),
  description: z.string().trim().min(1).max(1024),
})
export const MAX_SKILL = 65536
const skillFile = z.strictObject({ source: z.string().min(1).max(MAX_SKILL), enabled: z.boolean() })
export const extensionConfigSchema = z.strictObject({
  servers: z.array(mcpServerSchema).max(12),
  skills: z.array(skillFile).max(64),
})
export const extensionUpdateSchema = extensionConfigSchema.extend({ revision: z.string().length(64) })
export const extensionsSchema = extensionUpdateSchema.extend({
  skills: z.array(skillFile.extend(skillMetadataSchema.shape)).max(64),
})
export type Extensions = z.infer<typeof extensionsSchema>
export type ExtensionUpdate = z.infer<typeof extensionUpdateSchema>
export type Skill = Extensions['skills'][number]

const usageSchema = z.object({
  inputTokens: z.number(),
  outputTokens: z.number(),
  cachedTokens: z.number().optional(),
  cacheWriteTokens: z.number().optional(),
})
export type Usage = z.infer<typeof usageSchema>

const providerData = z.record(z.string(), z.record(z.string(), z.unknown()))
export type ProviderData = z.infer<typeof providerData>
// `step_limit` and `max_steps` stay in the schema so journals written before the step cap was removed still replay.
const resultStatus = z.enum(['ok', 'error', 'denied', 'interrupted', 'invalid_input', 'step_limit'])
export type ToolResultStatus = z.infer<typeof resultStatus>
const call = { callId: z.string().min(1), name: z.string().min(1), providerData: providerData.optional() }
const image = { path: z.string().min(1), mediaType: z.string().min(1) }
export const partSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('text'), text: z.string() }),
  z.strictObject({ type: z.literal('reasoning'), text: z.string(), providerData: providerData.optional() }),
  z.strictObject({ type: z.literal('image'), ...image }),
  z.strictObject({ type: z.literal('tool_call'), ...call, input: z.unknown() }),
  z.strictObject({
    type: z.literal('tool_result'),
    ...call,
    output: z.string(),
    isError: z.boolean(),
    status: resultStatus.optional(),
  }),
])
export type Part = z.infer<typeof partSchema>
export const messageSchema = z.strictObject({
  role: z.enum(['user', 'assistant']),
  parts: z.array(partSchema),
  at: z.number().optional(),
})
export type Message = z.infer<typeof messageSchema>
export const transcriptSchema = z.array(messageSchema).superRefine((messages, ctx) => {
  let pending: string[] = []
  for (const [index, message] of messages.entries()) {
    const assistant = message.role === 'assistant'
    const calls = message.parts.filter((p) => p.type === 'tool_call')
    const results = message.parts.filter((p) => p.type === 'tool_result')
    if (
      (assistant && results.length) ||
      (!assistant && calls.length) ||
      results.length !== pending.length ||
      results.some((p, i) => p.callId !== pending[i]) ||
      new Set(calls.map((p) => p.callId)).size !== calls.length
    ) {
      ctx.addIssue({ code: 'custom', path: [index], message: 'Invalid tool call/result pairing' })
    }
    pending = calls.map((p) => p.callId)
  }
  if (pending.length) ctx.addIssue({ code: 'custom', message: 'Unanswered tool calls' })
})

export const sessionIdSchema = z.string().regex(/^\d{8}-\d{6}-[a-f0-9]{6}$/)
export const DEFAULT_BOT = 'Default'
export const botNameSchema = z
  .string()
  .trim()
  .transform((name) => name.normalize())
  .pipe(
    z
      .string()
      .max(48)
      .regex(/^[\p{L}\p{N}][\p{L}\p{M}\p{N} _-]*$/u),
  )
export const settingsQuerySchema = z.strictObject({ bot: botNameSchema.optional() })
const personaText = z
  .string()
  .trim()
  .refine((value) => !value.includes('\0'))
const singleLine = personaText.regex(/^[^\r\n\u2028\u2029]*$/)
export const botPersonaSchema = z.strictObject({
  role: singleLine.max(120),
  style: singleLine.max(240),
  instructions: personaText.max(4000),
})
export type BotPersona = z.infer<typeof botPersonaSchema>
export const emptyPersona: BotPersona = { role: '', style: '', instructions: '' }
export const pathParam = z
  .string()
  .min(1)
  .refine((s) => !s.includes('\0'))
export const projectIdSchema = z.uuid()
export const projectNameSchema = singleLine.min(1).max(120)
const projectSchema = z.strictObject({
  id: projectIdSchema,
  name: projectNameSchema,
  cwd: pathParam,
  // Cross-restart directory identity; optional only for catalogs from older versions, null when unverifiable.
  dirId: z
    .string()
    .regex(/^\d+:\d+$/)
    .nullable()
    .optional(),
  createdAt: z.int().nonnegative(),
  updatedAt: z.int().nonnegative(),
})
export type Project = z.infer<typeof projectSchema>
export const projectListSchema = z.object({ projects: z.array(projectSchema) })
export const projectResponseSchema = z.object({ project: projectSchema })
export const createProjectSchema = z.strictObject({ cwd: pathParam, name: projectNameSchema.optional() })
export const renameProjectSchema = z.strictObject({ name: projectNameSchema })
export const updateThreadSchema = z
  .strictObject({ title: projectNameSchema.optional(), archived: z.boolean().optional() })
  .refine(({ title, archived }) => title !== undefined || archived !== undefined)
export type ThreadUpdate = z.infer<typeof updateThreadSchema>
export const createSessionSchema = z
  .strictObject({
    cwd: pathParam.optional(),
    bot: botNameSchema.optional(),
    projectId: projectIdSchema.optional(),
    title: z.string().trim().optional(),
    model: modelRefSchema.optional(),
  })
  .refine(({ bot, cwd, projectId }) => [bot, cwd, projectId].filter(Boolean).length <= 1)
export const sessionMetaSchema = z.object({
  id: sessionIdSchema,
  title: z.string(),
  cwd: pathParam,
  bot: botNameSchema.optional(),
  projectId: projectIdSchema.optional(),
  createdAt: z.number(),
  updatedAt: z.number(),
  model: modelRefSchema,
  approvalMode: approvalModeSchema,
  archived: z.boolean().optional(),
  pinned: z.boolean().optional(),
})
export type SessionMeta = z.infer<typeof sessionMetaSchema>
const count = z.string().regex(/^\d+$/).transform(Number).pipe(z.int().nonnegative())
export const listSessionsSchema = z.strictObject({
  limit: count.default(50),
  archived: z.enum(['0', '1']).default('0'),
  projectId: projectIdSchema.optional(),
  includeProjects: z.literal('1').optional(),
})
export const historySchema = z.strictObject({ history: z.literal('recent').optional() })
export const eventsSchema = z.strictObject({ after: count })
export const MAX_IMAGE = 4 * 1024 * 1024
export const MAX_BODY = 10 * 1024 * 1024
export const mediaType = z.enum(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])
export const attachmentPath = z.string().regex(/^attachments\/[\w.-]+\.(png|jpe?g|gif|webp)$/)
const imageInput = z.union([
  z.strictObject({ mediaType, dataBase64: z.base64().min(1) }),
  z.strictObject({ mediaType, path: attachmentPath }),
])
export type ImageInput = z.infer<typeof imageInput>
export const sendMessageSchema = z
  .strictObject({
    text: z.string(),
    images: z.array(imageInput).optional(),
    mode: z.enum(['steer', 'queue']).optional(),
  })
  .refine((m) => m.text.trim() || m.images?.length)
export const approvalSchema = z.strictObject({
  decision: z.enum(['allow', 'deny']),
  remember: z.boolean().optional(),
})
export const ticketSchema = z.strictObject({ scope: pathParam })
export const ticketResponseSchema = z.object({ ticket: z.string().min(1), expiresAt: z.int().positive() })
export const fileSchema = z.strictObject({ path: pathParam, ticket: z.string().optional() })
export const diffSchema = z.strictObject({ path: pathParam })
export const emptyBodySchema = z.strictObject({})
export interface SendResult {
  queued: boolean
  queueId?: string
}
const fileChange = z.object({
  path: z.string(),
  status: z.enum(['added', 'modified', 'deleted']),
  additions: z.int().nonnegative(),
  deletions: z.int().nonnegative(),
})
export type FileChange = z.infer<typeof fileChange>
export const changesSchema = z.object({ commit: z.string().nullable(), files: z.array(fileChange) })
export const undoSchema = z.object({ restored: z.array(z.string()), removed: z.array(z.string()) })
const queuedMessage = z.object({ queueId: z.string(), text: z.string(), images: z.number().optional(), at: z.number() })
export type QueuedMessage = z.infer<typeof queuedMessage>
const queuedEntry = queuedMessage.extend({ images: z.array(z.object(image)) })
export type QueuedEntry = z.infer<typeof queuedEntry>
const approvalRequest = z.object({
  callId: z.string(),
  name: z.string(),
  input: z.unknown(),
  description: z.string().optional(),
  at: z.number(),
})
export type ApprovalRequest = z.infer<typeof approvalRequest>
const retry = z.object({ attempt: z.number(), delayMs: z.number(), reason: z.string() })
const context = z.object({ usedTokens: z.number(), windowTokens: z.number() })
const sessionState = sessionMetaSchema.extend({
  busy: z.boolean(),
  stopping: z.boolean(),
  undoAvailable: z.boolean(),
  compactionFailed: z.boolean().optional(),
  turn: z.number(),
  phase: z.enum(['idle', 'thinking', 'running_tool', 'awaiting_approval', 'retrying']),
  usage: usageSchema.extend({ cachedTokens: z.number(), costUsd: z.number() }),
  context,
  queued: z.array(queuedMessage),
  followups: z.array(queuedMessage),
  pendingApproval: approvalRequest.nullable(),
  retry: retry.nullable(),
  lastError: z.string().nullable(),
})
export type SessionState = z.infer<typeof sessionState>
const sessionSummary = sessionMetaSchema.omit({ approvalMode: true }).extend({
  busy: z.boolean(),
  turn: z.number(),
  contextUsed: z.number(),
  contextWindow: z.number(),
  costUsd: z.number(),
  lastMessage: z.string().optional(),
})
export type SessionSummary = z.infer<typeof sessionSummary>
export const sessionListSchema = z.object({
  sessions: z.array(sessionSummary),
  bots: z.array(botNameSchema).optional(),
  projects: projectListSchema.shape.projects.optional(),
})
export const createdSessionSchema = z.object({ session: sessionSummary })
export const okSchema = z.object({ ok: z.literal(true) })
export const stateResponseSchema = z.object({ state: sessionState })
export interface SessionOpen {
  session: SessionSummary
  state: SessionState
  seq: number
  history: WireEvent[]
}
// Keep `max_steps` (and `step_limit` above): §9.3 event type, plus old journals must still validate on replay.
export const turnStatus = z.enum(['done', 'error', 'interrupted', 'max_steps'])
export type TurnEndStatus = z.infer<typeof turnStatus>
const record = z.object({ ts: z.number(), turn: z.int().nonnegative() })
const tool = { callId: z.string(), tool: z.string() }
export const journalSchema = z.discriminatedUnion('kind', [
  record.extend({
    kind: z.literal('user'),
    text: z.string(),
    images: z.array(z.string()).optional(),
    queued: z.boolean().optional(),
    queueId: z.string().optional(),
  }),
  record.extend({ kind: z.literal('assistant'), text: z.string() }),
  record.extend({ kind: z.literal('reasoning'), text: z.string() }),
  record.extend({
    kind: z.literal('model_call'),
    purpose: z.literal('compaction').optional(),
    ...usageSchema.shape,
    model: modelRefSchema,
    costUsd: z.number().optional(),
    latencyMs: z.number(),
    status: z.enum(['ok', 'error', 'aborted']),
    usedTokens: z.number().optional(),
    windowTokens: z.number().optional(),
  }),
  record.extend({ kind: z.literal('tool_call'), ...tool, args: z.unknown() }),
  record.extend({
    kind: z.literal('tool_result'),
    ...tool,
    output: z.string(),
    isError: z.boolean(),
    status: resultStatus,
    exitCode: z.number().optional(),
    durationMs: z.number(),
    truncated: z.boolean().optional(),
    outputPath: z.string().optional(),
  }),
  record.extend({ kind: z.literal('approval'), ...tool, ...approvalSchema.shape }),
  record.extend({ kind: z.literal('changes'), ...changesSchema.shape }),
  record.extend({
    kind: z.literal('compaction'),
    beforeTokens: z.number(),
    afterTokens: z.number(),
    windowTokens: z.number().optional(),
  }),
  record.extend({ kind: z.literal('interrupt') }),
  record.extend({
    kind: z.literal('turn_end'),
    status: turnStatus,
    durationMs: z.number(),
    commands: z.number(),
    failures: z.number(),
    usage: usageSchema.optional(),
    error: z.string().optional(),
  }),
  record.extend({ kind: z.literal('error'), message: z.string(), code: z.string().optional() }),
])
export type JournalRecord = z.infer<typeof journalSchema>
export type JournalFields = {
  [R in JournalRecord as R['kind']]: Omit<R, 'kind' | 'ts' | 'turn'>
}
const event = z.object({ at: z.number() })
const loopEvent = z.discriminatedUnion('type', [
  event.extend({
    type: z.literal('user'),
    text: z.string(),
    images: z.number().optional(),
    attachments: z.array(attachmentPath).optional(),
    queued: z.boolean().optional(),
    queueId: z.string().optional(),
    n: z.number().optional(),
  }),
  event.extend({ type: z.literal('model_call'), turn: z.number() }),
  event.extend({ type: z.enum(['text', 'reasoning']), delta: z.string(), replay: z.boolean().optional() }),
  event.extend({ type: z.enum(['block_end', 'retry_end']) }),
  approvalRequest.extend({ type: z.literal('tool_start'), editsContext: z.boolean().optional() }),
  event.extend({ type: z.literal('tool_output'), callId: z.string(), delta: z.string() }),
  event.extend({
    type: z.literal('tool_end'),
    callId: z.string(),
    name: z.string(),
    output: z.string(),
    isError: z.boolean(),
    status: resultStatus,
    exitCode: z.number().optional(),
    durationMs: z.number().optional(),
    outputPath: z.string().optional(),
  }),
  approvalRequest.extend({ type: z.literal('approval_request') }),
  event.extend({ type: z.literal('approval_result'), callId: z.string(), decision: approvalSchema.shape.decision }),
  event.extend({ type: z.literal('retry'), ...retry.shape }),
  event.extend({ type: z.literal('context'), ...context.shape }),
  event.extend({ type: z.literal('compaction'), beforeTokens: z.number(), afterTokens: z.number() }),
  event.extend({ type: z.literal('error'), message: z.string(), code: z.string().optional() }),
  event.extend({
    type: z.literal('turn_end'),
    status: turnStatus,
    summary: z.string().optional(),
    error: z.string().optional(),
    usage: usageSchema,
    durationMs: z.number(),
    commands: z.number(),
    failures: z.number(),
    giveBack: z.array(queuedEntry).optional(),
  }),
])
export type LoopEvent = z.infer<typeof loopEvent>
const sessionEvent = z.discriminatedUnion('type', [
  ...loopEvent.options,
  event.extend({ type: z.enum(['queue_changed', 'state']), state: sessionState }),
  event.extend({ type: z.literal('unqueued'), queueId: z.string(), state: sessionState }),
  event.extend({
    type: z.literal('returned'),
    returnId: z.string(),
    texts: z.array(z.string()),
    images: z.number().optional(),
  }),
  event.extend({ type: z.literal('changes'), ...changesSchema.shape }),
  event.extend({ type: z.literal('title'), title: z.string() }),
  event.extend({ type: z.literal('deleted') }),
])
export type SessionEvent = z.infer<typeof sessionEvent>
const sequence = z.object({ seq: z.int().nonnegative() })
export type WireEvent = { seq: number } & (
  | SessionEvent
  | { type: 'hello'; at: number; resumed: boolean; state: SessionState; snapshot?: SessionOpen }
)
export const sessionOpenSchema: z.ZodType<SessionOpen> = sequence.extend({
  session: sessionSummary,
  state: sessionState,
  // A hello is only valid at the start of a stream, never inside replay history.
  history: z.array(sessionEvent.and(sequence)),
})
export const wireEventSchema: z.ZodType<WireEvent> = z
  .discriminatedUnion('type', [
    ...sessionEvent.options,
    event.extend({
      type: z.literal('hello'),
      resumed: z.boolean(),
      state: sessionState,
      snapshot: sessionOpenSchema.optional(),
    }),
  ])
  .and(sequence)
