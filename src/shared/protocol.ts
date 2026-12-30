import { z } from 'zod'

// Wire types shared by the agent engine, the server and the web UI (Spec §4.1). Everything that crosses a layer
// boundary is declared here and nowhere else.

/** Every API error body carries one of these codes (Spec §9.4). */
export type ErrorCode =
  | 'bad_request'
  | 'unauthorized'
  | 'forbidden'
  | 'not_found'
  | 'conflict'
  | 'history_changed'
  | 'session_busy'
  | 'rate_limited'
  | 'internal'

export interface ErrorBody {
  error: { code: ErrorCode; message: string }
}

/** GET /api/ping: the only unauthenticated route, and it reveals nothing but the version. */
export interface PingResponse {
  ok: true
  version: string
}

export const modelRefSchema = z.strictObject({ provider: z.string().min(1), id: z.string().min(1) })
export type ModelRef = z.infer<typeof modelRefSchema>
export interface ModelInfo extends ModelRef {
  contextWindow?: number
}
export const approvalModeSchema = z.enum(['ask', 'auto'])
export type ApprovalMode = z.infer<typeof approvalModeSchema>
const usageSchema = z.object({
  inputTokens: z.number(),
  outputTokens: z.number(),
  cachedTokens: z.number().optional(),
  cacheWriteTokens: z.number().optional(),
})
export type Usage = z.infer<typeof usageSchema>

const providerData = z.record(z.string(), z.record(z.string(), z.unknown()))
export type ProviderData = z.infer<typeof providerData>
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
export const pathParam = z
  .string()
  .min(1)
  .refine((s) => !s.includes('\0'))
export const createSessionSchema = z.strictObject({
  cwd: pathParam.optional(),
  title: z.string().trim().optional(),
  model: modelRefSchema.optional(),
})
export const sessionMetaSchema = z.object({
  id: sessionIdSchema,
  title: z.string(),
  cwd: pathParam,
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
})
export const historySchema = z.strictObject({ history: z.literal('recent').optional() })
export const eventsSchema = z.strictObject({ after: count })
const mediaType = z.enum(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])
const imageInput = z.union([
  z.strictObject({ mediaType, dataBase64: z.base64().min(1) }),
  z.strictObject({ mediaType, path: z.string().regex(/^attachments\/[\w.-]+\.(png|jpe?g|gif|webp)$/) }),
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
export interface QueuedMessage {
  queueId: string
  text: string
  images?: number
  at: number
}
export interface QueuedEntry {
  queueId: string
  text: string
  images: { path: string; mediaType: string }[]
  at: number
}
export interface ApprovalRequest {
  callId: string
  name: string
  input: unknown
  description?: string
  at: number
}
export interface SessionState extends SessionMeta {
  busy: boolean
  stopping: boolean
  undoAvailable: boolean
  turn: number
  phase: 'idle' | 'thinking' | 'running_tool' | 'awaiting_approval' | 'retrying'
  usage: { inputTokens: number; outputTokens: number; cachedTokens: number; costUsd: number }
  context: { usedTokens: number; windowTokens: number }
  queued: QueuedMessage[]
  followups: QueuedMessage[]
  pendingApproval: ApprovalRequest | null
  retry: { attempt: number; delayMs: number; reason: string } | null
  lastError: string | null
}
export interface SessionSummary extends Omit<SessionMeta, 'approvalMode'> {
  busy: boolean
  turn: number
  contextUsed: number
  contextWindow: number
  costUsd: number
  lastMessage?: string
}
export interface SessionOpen {
  session: SessionSummary
  state: SessionState
  seq: number
  history: WireEvent[]
}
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
  record.extend({ kind: z.literal('changes'), commit: z.string().nullable(), files: z.array(fileChange) }),
  record.extend({ kind: z.literal('compaction'), beforeTokens: z.number(), afterTokens: z.number() }),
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
export type LoopEvent = { at: number } & (
  | { type: 'user'; text: string; images?: number; queued?: boolean; queueId?: string; n?: number }
  | { type: 'model_call'; turn: number }
  | { type: 'text' | 'reasoning'; delta: string; replay?: boolean }
  | { type: 'block_end' | 'retry_end' }
  | ({ type: 'tool_start'; editsContext?: boolean } & ApprovalRequest)
  | { type: 'tool_output'; callId: string; delta: string }
  | {
      type: 'tool_end'
      callId: string
      name: string
      output: string
      isError: boolean
      status: ToolResultStatus
      exitCode?: number
      durationMs?: number
      outputPath?: string
    }
  | ({ type: 'approval_request' } & ApprovalRequest)
  | { type: 'approval_result'; callId: string; decision: 'allow' | 'deny' }
  | ({ type: 'retry' } & NonNullable<SessionState['retry']>)
  | { type: 'context'; usedTokens: number; windowTokens: number }
  | { type: 'compaction'; beforeTokens: number; afterTokens: number }
  | { type: 'error'; message: string; code?: string }
  | {
      type: 'turn_end'
      status: TurnEndStatus
      summary?: string
      error?: string
      usage: Usage
      durationMs: number
      commands: number
      failures: number
      giveBack?: QueuedEntry[]
    }
)
export type SessionEvent = { at: number } & (
  | LoopEvent
  | { type: 'queue_changed' | 'state'; state: SessionState }
  | { type: 'unqueued'; queueId: string; state: SessionState }
  | { type: 'returned'; returnId: string; texts: string[]; images?: number }
  | { type: 'changes'; commit: string | null; files: FileChange[] }
  | { type: 'title'; title: string }
  | { type: 'deleted' }
)
export type WireEvent = { seq: number } & (
  | SessionEvent
  | { type: 'hello'; at: number; resumed: boolean; state: SessionState; snapshot?: SessionOpen }
)
