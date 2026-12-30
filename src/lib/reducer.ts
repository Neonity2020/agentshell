import type { ApprovalRequest, SessionOpen, SessionState, TurnEndStatus, WireEvent } from '../shared/protocol'
import { tokens, toolTitle } from './format'

export interface UiState {
  sessionId: string | null
  state: SessionState | null
  items: TimelineItem[]
  lastSeq: number
  connection: 'connecting' | 'live' | 'reconnecting' | 'closed'
  replaying: boolean
  pendingText: string
  approval: ApprovalRequest | null
  unseen: boolean
  phaseAt: number
}

export type TimelineItem = { id: string; at: number } & (
  | { kind: 'user'; text: string; images?: number; attachments?: string[]; queued?: boolean }
  | { kind: 'assistant'; text: string; reasoning?: string; reasoningMs?: number; streaming?: boolean }
  | { kind: 'tools'; live: boolean; items: ToolItem[] }
  | { kind: 'divider'; text: string }
  | { kind: 'turn_end'; status: TurnEndStatus; durationMs: number; commands: number; failures: number }
  | { kind: 'error'; message: string }
)

export interface ToolItem {
  callId: string
  name: string
  title: string
  input: unknown
  status: 'running' | 'ok' | 'error' | 'interrupted' | 'awaiting_approval' | 'denied'
  output: string
  outputPath?: string
  exitCode?: number
  durationMs?: number
  startedAt: number
  editsContext?: boolean
}

export const initialState: UiState = {
  sessionId: null,
  state: null,
  items: [],
  lastSeq: 0,
  connection: 'connecting',
  replaying: false,
  pendingText: '',
  approval: null,
  unseen: false,
  phaseAt: 0,
}

function replaceState(ui: UiState, state: SessionState, at: number): UiState {
  const changed = ui.state?.phase !== state.phase || ui.state?.stopping !== state.stopping
  return { ...ui, state, sessionId: state.id, approval: state.pendingApproval, phaseAt: changed ? at : ui.phaseAt }
}

function removeQueued(ui: UiState, id: string | undefined): UiState {
  if (!id) return ui
  return { ...ui, items: ui.items.filter((item) => !(item.kind === 'user' && item.queued && item.id === id)) }
}

// Queue echoes can arrive in the middle of a model delta or a parallel batch.
function tail(ui: UiState) {
  return ui.items.findLastIndex((item) => item.kind !== 'user' || !item.queued)
}

export function revealText(ui: UiState, count: number): UiState {
  if (!ui.pendingText || !count) return ui
  const i = tail(ui)
  const item = ui.items[i]
  if (item?.kind !== 'assistant' || !item.streaming) return ui
  const text = item.text + ui.pendingText.slice(0, count)
  return { ...ui, pendingText: ui.pendingText.slice(count), items: ui.items.with(i, { ...item, text }) }
}

function seal(ui: UiState, at: number): UiState {
  const i = tail(ui)
  const item = ui.items[i]
  if (item?.kind === 'tools' && item.live) return { ...ui, items: ui.items.with(i, { ...item, live: false }) }
  if (item?.kind === 'assistant' && item.streaming) {
    const done = { ...item, text: item.text + ui.pendingText, streaming: false }
    if (done.reasoning) done.reasoningMs ??= Math.max(0, at - item.at)
    return { ...ui, pendingText: '', items: ui.items.with(i, done) }
  }
  return ui
}

type ToolEvent = Extract<
  WireEvent,
  { type: 'approval_request' | 'approval_result' | 'tool_start' | 'tool_end' | 'tool_output' }
>

function updateTool(ui: UiState, event: ToolEvent): UiState {
  const { callId, at } = event
  const i = tail(ui)
  const last = ui.items[i]
  const group = last?.kind === 'tools' && last.live ? last : undefined
  const tools = group?.items ?? []
  // IDs are unique within a model step, but one group may span several steps.
  const index = tools.findLastIndex((tool) => tool.callId === callId && tool.durationMs === undefined)
  let tool = tools[index]
  if (event.type === 'approval_request' || event.type === 'tool_start') {
    tool = {
      callId,
      name: event.name,
      input: event.input,
      title: toolTitle(event),
      output: '',
      startedAt: at,
      status: event.type === 'approval_request' ? 'awaiting_approval' : 'running',
      editsContext: event.type === 'tool_start' ? event.editsContext : undefined,
    }
  } else if (event.type === 'tool_end') {
    const { name, output, status, exitCode, durationMs } = event
    // Invalid, denied and interrupted calls may have no corresponding tool_start.
    tool = {
      ...(tool ?? { callId, name, input: null, title: name, startedAt: at }),
      output,
      outputPath: event.outputPath,
      exitCode,
      durationMs: durationMs ?? 0,
      status:
        status === 'invalid_input' || status === 'step_limit' ? 'error' : (status ?? (event.isError ? 'error' : 'ok')),
    }
  } else if (!tool) return ui
  else if (event.type === 'tool_output') tool = { ...tool, output: tool.output + event.delta }
  else if (event.decision === 'allow') tool = { ...tool, status: 'running' }
  else tool = { ...tool, status: 'denied', output: 'Denied by user' }

  const items = index < 0 ? [...tools, tool] : tools.with(index, tool)
  if (group) return { ...ui, items: ui.items.with(i, { ...group, items }) }
  const next = seal(ui, at)
  return { ...next, items: [...next.items, { kind: 'tools', at, id: `tools-${event.seq}`, live: true, items }] }
}

export function applyEvent(previous: UiState, event: WireEvent): UiState {
  const { at, seq } = event
  if (event.type === 'hello') {
    if (!event.resumed && event.snapshot) return applySnapshot(event.snapshot)
    return replaceState(previous, event.state, at)
  }
  let ui = { ...previous, lastSeq: seq }
  const id = `${event.type}-${seq}`
  switch (event.type) {
    case 'queue_changed':
    case 'state':
      return replaceState(ui, event.state, at)
    case 'unqueued':
      return replaceState(removeQueued(ui, event.queueId), event.state, at)
    case 'returned':
      return removeQueued(ui, event.returnId)
    case 'title':
      return ui.state ? { ...ui, state: { ...ui.state, title: event.title } } : ui
    case 'user': {
      ui = removeQueued(ui, event.queueId)
      if (!event.queued) ui = seal(ui, at)
      const { text, images, attachments, queued } = event
      const item: TimelineItem = { kind: 'user', id: event.queueId ?? id, text, images, attachments, queued, at }
      return { ...ui, items: [...ui.items, item] }
    }
    case 'reasoning':
    case 'text': {
      const i = tail(ui)
      const last = ui.items[i]
      const current = last?.kind === 'assistant' && last.streaming ? last : undefined
      if (!current) ui = seal(ui, at)
      const assistant: TimelineItem = { kind: 'assistant', text: '', streaming: true, id, at, ...current }
      if (event.type === 'reasoning') assistant.reasoning = (assistant.reasoning ?? '') + event.delta
      else {
        if (assistant.reasoning) assistant.reasoningMs ??= Math.max(0, at - assistant.at)
        ui.pendingText += event.delta
        if (ui.replaying || event.replay) {
          assistant.text += ui.pendingText
          ui.pendingText = ''
        } else if (current && current.reasoningMs === assistant.reasoningMs) return ui
      }
      return {
        ...ui,
        items: current ? ui.items.with(i, assistant) : [...ui.items, assistant],
      }
    }
    case 'block_end':
      return ui.items[tail(ui)]?.kind === 'assistant' ? seal(ui, at) : ui
    case 'approval_request': {
      const { callId, name, input, description } = event
      return updateTool({ ...ui, approval: { callId, name, input, description, at } }, event)
    }
    case 'approval_result':
      return updateTool({ ...ui, approval: null }, event)
    case 'tool_output':
    case 'tool_start':
    case 'tool_end':
      if (event.type === 'tool_end' && ui.approval?.callId === event.callId) ui.approval = null
      return updateTool(ui, event)
    case 'context': {
      const last = ui.items[tail(ui)]
      if (last?.kind === 'assistant' && last.reasoning && ui.replaying) ui = seal(ui, at)
      const { usedTokens, windowTokens } = event
      return ui.state ? { ...ui, state: { ...ui.state, context: { usedTokens, windowTokens } } } : ui
    }
    case 'compaction': {
      const text = `Context compacted · ${tokens(event.beforeTokens)} → ${tokens(event.afterTokens)} tokens`
      ui = seal(ui, at)
      return { ...ui, items: [...ui.items, { kind: 'divider', id, at, text }] }
    }
    case 'error':
      ui = seal(ui, at)
      return { ...ui, items: [...ui.items, { kind: 'error', message: event.message, id, at }] }
    case 'turn_end': {
      const { status, durationMs, commands, failures } = event
      for (const entry of event.giveBack ?? []) ui = removeQueued(ui, entry.queueId)
      ui = seal(ui, at)
      const last = ui.items.at(-1)
      if (event.error && !(last?.kind === 'error' && last.message === event.error))
        ui.items = [...ui.items, { kind: 'error', message: event.error, at, id: `error-${seq}` }]
      return {
        ...ui,
        approval: null,
        items: [...ui.items, { kind: 'turn_end', id, at, status, durationMs, commands, failures }],
      }
    }
    case 'retry':
      return { ...ui, phaseAt: at }
    case 'deleted':
      return { ...ui, connection: 'closed', approval: null }
    default:
      return ui
  }
}

export function applySnapshot(snapshot: SessionOpen): UiState {
  const { history, state, seq } = snapshot
  let ui = history.reduce(applyEvent, { ...initialState, replaying: true })
  if (state.pendingApproval) ui = applyEvent(ui, { ...state.pendingApproval, type: 'approval_request', seq })
  for (const entry of [...state.queued, ...state.followups].sort((a, b) => a.at - b.at))
    ui = applyEvent(ui, { ...entry, type: 'user', queued: true, seq })
  ui = replaceState(ui, state, state.pendingApproval?.at ?? history.at(-1)?.at ?? state.updatedAt)
  return { ...ui, lastSeq: seq, replaying: false }
}
