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
export interface Usage {
  inputTokens: number
  outputTokens: number
  cachedTokens?: number
  cacheWriteTokens?: number
}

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

export interface SessionMeta {
  id: string
  title: string
  cwd: string
  createdAt: number
  updatedAt: number
  model: ModelRef
  approvalMode: ApprovalMode
  archived?: boolean
  pinned?: boolean
}
export interface FileChange {
  path: string
  status: 'added' | 'modified' | 'deleted'
  additions: number
  deletions: number
}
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
export type TurnEndStatus = 'done' | 'error' | 'interrupted' | 'max_steps'
export interface JournalFields {
  user: { text: string; images?: string[]; queued?: boolean; queueId?: string }
  assistant: { text: string }
  reasoning: { text: string }
  model_call: Usage & { model: ModelRef; costUsd?: number; latencyMs: number; status: 'ok' | 'error' | 'aborted' }
  tool_call: { callId: string; tool: string; args: unknown }
  tool_result: {
    callId: string
    tool: string
    output: string
    isError: boolean
    status: ToolResultStatus
    exitCode?: number
    durationMs: number
    truncated?: boolean
    outputPath?: string
  }
  approval: { callId: string; tool: string; decision: 'allow' | 'deny'; remember?: boolean }
  changes: { commit: string | null; files: FileChange[] }
  compaction: { beforeTokens: number; afterTokens: number }
  interrupt: Record<never, never>
  turn_end: { status: TurnEndStatus; durationMs: number; commands: number; failures: number; usage?: Usage }
  error: { message: string; code?: string }
}
export type JournalRecord = {
  [K in keyof JournalFields]: { ts: number; turn: number; kind: K } & JournalFields[K]
}[keyof JournalFields]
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
export type WireEvent = { seq: number; at: number } & (
  | LoopEvent
  | { type: 'hello'; resumed: boolean; state: SessionState; snapshot?: SessionOpen }
  | { type: 'queue_changed' | 'state'; state: SessionState }
  | { type: 'unqueued'; queueId: string; state: SessionState }
  | { type: 'returned'; returnId: string; texts: string[]; images?: number }
  | { type: 'changes'; commit: string | null; files: FileChange[] }
  | { type: 'title'; title: string }
  | { type: 'deleted' }
)
