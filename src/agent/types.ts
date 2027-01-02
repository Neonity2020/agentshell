import type { z } from 'zod'
import type {
  ApprovalMode,
  ApprovalRequest,
  BotPersona,
  Extensions,
  LoopEvent,
  Message,
  ModelInfo,
  ModelRef,
  Part,
  ProviderData,
  QueuedEntry,
  ToolResultStatus,
  Usage,
} from '../shared/protocol'
import type { RunLimits } from './governance'
import type { ShellAccess } from './sandbox'

export type {
  ApprovalMode,
  LoopEvent,
  Message,
  ModelInfo,
  ModelRef,
  Part,
  ProviderData,
  QueuedEntry,
  ToolResultStatus,
  Usage,
} from '../shared/protocol'
export type ToolCall = Extract<Part, { type: 'tool_call' }>
export type ToolResultPart = Extract<Part, { type: 'tool_result' }>

export interface ToolDef<I = unknown> {
  name: string
  displayName?: string
  description: string
  schema: z.ZodType<I>
  parameters?: Record<string, unknown>
  readOnly: boolean
  execute(input: I, ctx: ToolContext): Promise<ToolResult>
}
export interface ToolResult {
  output: string
  isError?: boolean
  status?: ToolResultStatus
  exitCode?: number
  durationMs?: number
  outputPath?: string
  details?: Record<string, unknown>
}
/** Durable memory scopes the host has in scope for one turn (Spec §8.3). */
export interface MemoryScope {
  bot?: string
  projectId?: string
}
export interface ToolContext {
  callId: string
  sessionId: string
  cwd: string
  sessionDir: string
  shellAccess?: ShellAccess
  readRegistry: Map<string, string>
  signal: AbortSignal
  emit: (e: LoopEvent) => void
  requestApproval(
    req: Pick<ApprovalRequest, 'callId' | 'name' | 'input' | 'description'>,
    signal?: AbortSignal,
  ): Promise<boolean>
}
export interface ToolJsonSchema {
  type: 'function'
  name: string
  description: string
  parameters: Record<string, unknown>
}
export interface ModelRequest {
  system: string
  messages: Message[]
  tools: ToolJsonSchema[]
  maxTokens?: number
  signal: AbortSignal
  cacheHints?: { system?: boolean; tools?: boolean; messagesAt?: number[] }
}
export type ModelStreamEvent =
  | { type: 'text_delta'; text: string }
  | { type: 'reasoning_delta'; text: string }
  | { type: 'reasoning_end'; providerData?: ProviderData }
  | ToolCall
  | { type: 'usage'; usage: Usage }
  | { type: 'done'; stopReason: 'end_turn' | 'tool_use' | 'max_tokens' | 'refusal' }

export interface Provider {
  readonly id: string
  listModels(): ModelInfo[]
  stream(req: ModelRequest): AsyncIterable<ModelStreamEvent>
}
export class ProviderError extends Error {
  constructor(
    message: string,
    readonly opts: { status?: number; retryable: boolean; retryAfterMs?: number },
  ) {
    super(message)
    this.name = 'ProviderError'
  }
}
/** Snapshot handed to `shouldStop` at each step: what this turn has done and spent so far. */
export interface TurnStats {
  steps: number
  commands: number
  failures: number
  usage: Usage
}
export interface RunTurnInput {
  sessionDir: string
  cwd: string
  transcript: Message[]
  userText: string
  images?: QueuedEntry['images']
  model: ModelRef
  provider: Provider
  tools: ToolDef[]
  approvalMode: ApprovalMode
  signal: AbortSignal
  peekSteers?: () => QueuedEntry[]
  takeSteers: () => QueuedEntry[]
  requestApproval: ToolContext['requestApproval']
  deps: {
    contextWindow: number
    lastContextTokens?: number
    compactionThreshold?: number
    compactionProvider?: Provider
    outputDir: string
    now: () => number
    turn?: number
    readRegistry?: Map<string, string>
    home?: string
    shellAccess?: ShellAccess
    drainToolsOnAbort?: boolean
    /** How long an aborted turn waits for cancelled tools before it gives up on them. */
    drainTimeoutMs?: number
    memory?: MemoryScope
    persona?: BotPersona | Error
    extensions?: () => Extensions
    runLimits?: RunLimits
    retryMax?: number
    sleep?: (ms: number, signal: AbortSignal) => Promise<void>
    persist?: () => Promise<void>
    beforeModel?: () => Promise<void>
    allowedTools?: ReadonlySet<string>
    onModelCall?: (
      usage: Usage,
      status: 'ok' | 'error' | 'aborted',
      latencyMs: number,
      usedTokens?: number,
      purpose?: 'compaction',
    ) => void
    // A non-empty reason stops the turn before the next model call. The engine stays money-agnostic:
    // hosts turn this into a cost or step budget (Spec §7.4).
    shouldStop?: (stats: TurnStats) => string | undefined
  }
}
