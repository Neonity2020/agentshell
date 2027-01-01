import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { MAX_STEPS, runTurn } from '../agent/loop'
import { calculateCostUsd, type PricingTable } from '../agent/pricing'
import { Snapshots } from '../agent/snapshot'
import { TOOLS } from '../agent/tools/registry'
import type { Provider, RunTurnInput, ToolDef } from '../agent/types'
import type {
  ApprovalRequest,
  ModelRef,
  QueuedEntry,
  SendResult,
  SessionEvent,
  SessionOpen,
  SessionState,
  ThreadUpdate,
  TurnEndStatus,
  WireEvent,
} from '../shared/protocol'
import { requiresFreshApproval } from '../shared/protocol'
import { readExtensions } from './extensions'
import { ApiError } from './http'
import { journalToEvents } from './replay'
import { type SessionStore, type StoredState, sessionSummary } from './store'

export const RING_MAX = 2000
interface ControllerOptions {
  provider: Provider
  contextWindow: number
  compactionModel?: ModelRef
  compactionProvider?: Provider
  compactionThreshold?: number
  getPersona?: () => RunTurnInput['deps']['persona']
  getWebSearch?: () => ToolDef | undefined
  pricing?: PricingTable
  requestApproval?: RunTurnInput['requestApproval']
  onEvent?: (event: WireEvent) => void
}
type Entry = Pick<QueuedEntry, 'text' | 'images'> & Partial<QueuedEntry>

export class SessionController {
  readonly id: string
  readonly dir: string
  readonly cwd: string
  private readonly snapshots: Snapshots
  private readonly readRegistry = new Map<string, string>()
  private readonly pending: QueuedEntry[] = []
  private readonly steers = new Set<string>()
  private readonly ring: WireEvent[] = []
  private readonly subscribers = new Set<(event?: WireEvent) => void>()
  private active?: AbortController
  private closed = false
  private undoing?: Promise<{ restored: string[]; removed: string[] }>
  private phase: SessionState['phase'] = 'idle'
  private retry: SessionState['retry'] = null
  private approval: ApprovalRequest | null = null
  private decision?: PromiseWithResolvers<boolean>
  private remember = false
  private queued: SessionState['queued'] = []
  private waiting: SessionState['followups'] = []
  private text = ''
  private reasoning = ''
  private reasoningAt = 0
  private textAt = 0
  private turn: number
  private contextTokens: number
  private compactionFailed?: boolean
  private options: ControllerOptions
  private readonly configure: () => ControllerOptions
  private usage: SessionState['usage']
  private lastError: string | null
  seq: number
  settled: Promise<TurnEndStatus> = Promise.resolve('done')

  constructor(
    readonly store: SessionStore,
    options: ControllerOptions | (() => ControllerOptions),
  ) {
    this.configure = typeof options === 'function' ? options : () => options
    this.options = this.configure()
    this.compactionFailed = store.state.compactionFailed
    this.id = store.meta.id
    this.dir = store.dir
    this.cwd = store.meta.cwd
    const { turn, status, seq, lastContextTokens, usage, totalCostUsd, lastError } = store.state
    this.turn = turn
    this.seq = seq
    this.contextTokens = lastContextTokens
    this.usage = usage ?? { inputTokens: 0, outputTokens: 0, cachedTokens: 0, costUsd: totalCostUsd }
    this.lastError = lastError ?? null
    this.snapshots = new Snapshots(store.home, this.cwd, this.dir, turn, store.meta.bot)
    if (status === 'running') this.phase = 'thinking'
  }

  checkpoint(turn = 0) {
    return this.snapshots.checkpoint(turn, (entries) => this.store.replace('snapshots.json', entries))
  }
  get busy() {
    return !!this.active
  }
  get stopping() {
    return this.active?.signal.aborted ?? false
  }
  get followups() {
    return this.pending.filter((entry) => !this.steers.has(entry.queueId))
  }

  state(): SessionState {
    return {
      ...this.store.meta,
      busy: this.busy || this.phase !== 'idle',
      stopping: this.stopping,
      undoAvailable: this.snapshots.commit !== null,
      compactionFailed: this.compactionFailed,
      turn: this.turn,
      phase: this.phase,
      usage: this.usage,
      context: { usedTokens: this.contextTokens, windowTokens: this.options.contextWindow },
      queued: this.queued,
      followups: this.waiting,
      pendingApproval: this.approval,
      retry: this.retry,
      lastError: this.lastError,
    }
  }

  open(): SessionOpen {
    const history = journalToEvents(this.store.records(), this.options.contextWindow)
    // Deltas aren't journaled until block_end, but after=seq will skip everything already streamed.
    const partial = (type: 'reasoning' | 'text', delta: string, at: number) => {
      if (delta) history.push({ type, delta: this.store.redact(delta), replay: true, at, seq: history.length + 1 })
    }
    partial('reasoning', this.reasoning, this.reasoningAt)
    partial('text', this.text, this.textAt)
    const recent = history.slice(-1000).map((e, i) => ({ ...e, seq: i + 1 }))
    const state = this.state()
    return { session: sessionSummary(state), state, seq: this.seq, history: recent }
  }

  async *events(after: number, signal?: AbortSignal): AsyncGenerator<WireEvent, void> {
    if (signal?.aborted) return
    this.ensureOpen()
    const live: WireEvent[] = []
    let wake = Promise.withResolvers<void>()
    let ended = false
    const listen = (event?: WireEvent) => {
      if (event) live.push(event)
      else ended = true
      wake.resolve()
    }
    const abort = () => wake.resolve()
    this.subscribers.add(listen)
    signal?.addEventListener('abort', abort, { once: true })
    try {
      // No await between registration and capturing both sides of the replay boundary.
      const seq = this.seq
      const first = this.ring[0]
      const resumed = !!first && after >= first.seq - 1 && after <= seq
      const replay = resumed ? this.ring.filter((event) => event.seq > after) : []
      const snapshot = resumed ? undefined : this.open()
      yield { type: 'hello', seq, at: Date.now(), resumed, state: this.state(), snapshot }
      for (const event of replay) {
        if (signal?.aborted) return
        yield event
      }
      while (!signal?.aborted) {
        const event = live.shift()
        if (event) yield event
        else if (ended) return
        else {
          await wake.promise
          wake = Promise.withResolvers<void>()
        }
      }
    } finally {
      signal?.removeEventListener('abort', abort)
      this.subscribers.delete(listen)
    }
  }

  private ensureOpen() {
    if (this.closed) throw new ApiError('history_changed', 'The session is closing.')
    this.store.check(true)
  }

  private save(status: StoredState['status'], seq: number, turn = this.turn) {
    this.store.saveState({
      turn,
      seq,
      status,
      usage: this.usage,
      lastContextTokens: this.contextTokens,
      compactionFailed: this.compactionFailed,
      totalCostUsd: this.usage.costUsd,
      lastError: this.lastError ?? undefined,
    })
  }

  private emit(event: SessionEvent) {
    if (event.type === 'turn_end') this.save(event.status, this.seq + 1)
    else if (!this.busy && this.store.state.status !== 'running') this.save(this.store.state.status, this.seq + 1)
    this.broadcast(event)
  }

  private broadcast(event: SessionEvent) {
    const wire = { ...event, seq: ++this.seq }
    this.ring.push(wire)
    if (this.ring.length > RING_MAX) this.ring.shift()
    for (const listener of this.subscribers) listener(wire)
    this.options.onEvent?.(wire)
  }

  private projectQueue() {
    this.queued = []
    this.waiting = []
    for (const { queueId, text, images, at } of this.pending) {
      const queue = this.steers.has(queueId) ? this.queued : this.waiting
      queue.push({ queueId, text, images: images.length, at })
    }
  }

  private changed() {
    this.emit({ type: 'queue_changed', state: this.state(), at: Date.now() })
  }

  setModel(model: ModelRef) {
    return this.updateThread({ model })
  }

  updateThread(patch: ThreadUpdate | { model: ModelRef }) {
    this.ensureOpen()
    if (this.busy || this.undoing) throw new ApiError('session_busy', 'Session is busy.')
    this.store.saveState({ ...this.store.state, seq: this.seq + 1 }, patch)
    if ('model' in patch) this.options = this.configure()
    const state = this.state()
    this.broadcast({ type: 'state', state, at: Date.now() })
    return state
  }

  interrupt() {
    if (!this.active || this.stopping) return
    this.active.abort()
    this.changed()
  }
  approve(callId: string, decision: 'allow' | 'deny', remember = false) {
    if (this.approval?.callId !== callId || !this.decision || this.stopping)
      throw new ApiError('not_found', 'No pending approval for this tool call.')
    this.remember = decision === 'allow' && remember && !requiresFreshApproval(this.approval.name)
    this.decision.resolve(decision === 'allow')
    this.decision = undefined
  }
  unqueue(queueId: string): SessionState {
    this.ensureOpen()
    const i = this.pending.findIndex((entry) => entry.queueId === queueId)
    if (i < 0) throw new ApiError('not_found', 'Queued message not found.')
    this.pending.splice(i, 1)
    this.steers.delete(queueId)
    this.projectQueue()
    const state = this.state()
    this.emit({ type: 'unqueued', queueId, state, at: Date.now() })
    return state
  }
  send(text: string, images: QueuedEntry['images'] = [], mode: 'steer' | 'queue' = 'steer'): SendResult {
    this.ensureOpen()
    if (this.undoing) throw new ApiError('session_busy', 'Undo in progress.')
    if (!text.trim() && !images.length) throw new ApiError('bad_request', 'A message or image is required.')
    this.store.validateMessage(
      text,
      images.map((image) => image.path),
    )
    if (this.busy) {
      const entry = { text, images, queueId: randomUUID(), at: Date.now() }
      this.pending.push(entry)
      if (mode === 'steer') this.steers.add(entry.queueId)
      this.projectQueue()
      this.emit({ type: 'user', queued: true, queueId: entry.queueId, text, images: images.length, at: entry.at })
      this.changed()
      return { queued: true, queueId: entry.queueId }
    }
    this.settled = this.dispatch({ text, images }, this.settled)
    return { queued: false }
  }
  private takeSteers() {
    if (!this.steers.size) return []
    const selected = this.pending.filter((entry) => this.steers.has(entry.queueId))
    this.pending.splice(0, this.pending.length, ...this.followups)
    this.steers.clear()
    this.projectQueue()
    return selected
  }

  private async dispatch(first: Entry, previous: Promise<TurnEndStatus>): Promise<TurnEndStatus> {
    const active = new AbortController()
    this.active = active
    this.phase = 'thinking'
    let next: Entry = first
    try {
      await previous
      for (;;) {
        const status = await this.run(next, active.signal)
        if (this.active !== active) return status
        await setImmediate()
        const following = this.pending[0]
        const error = following ? this.store.checkThreadError() : null
        if (!following || error) {
          this.lastError = error ?? this.lastError
          if (error) this.broadcast({ type: 'error', message: error, at: Date.now() })
          this.active = undefined
          this.phase = 'idle'
          this.changed()
          return status
        }
        this.pending.shift()
        this.steers.delete(following.queueId)
        this.projectQueue()
        next = following
      }
    } catch {
      active.abort()
      this.active = undefined
      this.phase = 'idle'
      this.store.rollback()
      this.turn = this.store.state.turn
      this.steers.clear()
      this.projectQueue()
      this.text = ''
      this.reasoning = ''
      this.resetRequests()
      this.lastError = 'Could not update the session on disk.'
      const at = Date.now()
      // An I/O failure must not require another successful write to release a waiting client.
      this.broadcast({ type: 'error', message: this.lastError, at })
      this.broadcast({ type: 'queue_changed', state: this.state(), at })
      this.broadcast({
        type: 'turn_end',
        status: 'error',
        error: this.lastError,
        at,
        commands: 0,
        failures: 0,
        durationMs: 0,
        usage: { inputTokens: 0, outputTokens: 0 },
      })
      return 'error'
    } finally {
      if (this.active === active) {
        this.active = undefined
        this.phase = 'idle'
      }
    }
  }

  private resetRequests() {
    this.retry = null
    this.approval = null
    this.decision = undefined
    this.remember = false
  }

  private async run(entry: Entry, signal: AbortSignal): Promise<TurnEndStatus> {
    this.options = this.configure()
    this.compactionFailed = undefined
    const { store, options } = this
    const { model, cwd, approvalMode } = store.meta
    const turn = this.turn + 1
    this.phase = 'thinking'
    this.lastError = null
    store.check()
    this.save('running', this.seq, turn)
    const persona = options.getPersona?.()
    const search = options.getWebSearch?.()
    let turnCost = 0
    if (turn === 1 && !store.meta.title && entry.text) {
      store.meta.title = Array.from(store.redact(entry.text)).slice(0, 60).join('')
      this.emit({ type: 'title', title: store.meta.title, at: Date.now() })
    }
    this.changed()
    await this.checkpoint(turn)
    let approvalPromise: Promise<boolean> | undefined
    const events = runTurn({
      sessionDir: store.dir,
      cwd,
      transcript: store.transcript,
      userText: entry.text,
      images: entry.images,
      model,
      provider: options.provider,
      tools: search ? [...TOOLS, search] : TOOLS,
      approvalMode,
      signal,
      requestApproval: options.requestApproval ?? (() => approvalPromise ?? Promise.resolve(false)),
      takeSteers: () => this.takeSteers(),
      deps: {
        home: store.home,
        persona,
        extensions: () => readExtensions(store.home),
        turn,
        contextWindow: options.contextWindow,
        compactionProvider: options.compactionProvider,
        compactionThreshold: options.compactionThreshold,
        lastContextTokens: this.contextTokens,
        readRegistry: this.readRegistry,
        allowedTools: store.allowedTools,
        outputDir: join(store.dir, 'outputs'),
        maxSteps: MAX_STEPS,
        now: Date.now,
        persist: () => store.persist(),
        beforeModel: () => store.reload(),
        onModelCall: (usage, status, latencyMs, usedTokens, purpose) => {
          const callModel = purpose === 'compaction' ? (options.compactionModel ?? model) : model
          const costUsd = calculateCostUsd(callModel, usage, options.pricing)
          turnCost += costUsd
          store.append(turn, Date.now(), 'model_call', {
            model: callModel,
            purpose,
            costUsd,
            ...usage,
            status,
            latencyMs,
            usedTokens,
            windowTokens: options.contextWindow,
          })
        },
      },
    })
    for await (const event of events) {
      const { at } = event
      const phase: SessionState['phase'] = this.phase
      switch (event.type) {
        case 'user':
          if (!event.queueId && entry.queueId) event.queueId = entry.queueId
          event.attachments = store.appendUser(turn, event)
          break
        case 'model_call':
          this.phase = 'thinking'
          break
        case 'text':
          if (!this.text) this.textAt = at
          this.text += event.delta
          break
        case 'reasoning':
          if (!this.reasoning) this.reasoningAt = at
          this.reasoning += event.delta
          break
        case 'block_end':
          if (this.reasoning) store.append(turn, this.reasoningAt, 'reasoning', { text: this.reasoning })
          store.append(turn, this.text ? this.textAt : at, 'assistant', { text: this.text })
          this.text = ''
          this.reasoning = ''
          break
        case 'context':
          this.contextTokens = event.usedTokens
          break
        case 'compaction': {
          const { beforeTokens, afterTokens } = event
          store.append(turn, at, 'compaction', { beforeTokens, afterTokens, windowTokens: options.contextWindow })
          this.contextTokens = afterTokens
          break
        }
        case 'retry':
          this.phase = 'retrying'
          this.retry = { attempt: event.attempt, delayMs: event.delayMs, reason: store.redact(event.reason) }
          event.reason = this.retry.reason
          break
        case 'retry_end':
          this.retry = null
          this.phase = 'thinking'
          break
        case 'approval_request': {
          const { callId, name, input, description } = event
          this.approval = { callId, name, input, description, at }
          this.phase = 'awaiting_approval'
          if (!options.requestApproval) {
            this.decision = Promise.withResolvers<boolean>()
            approvalPromise = this.decision.promise
          }
          break
        }
        case 'approval_result': {
          const tool = this.approval?.name ?? ''
          store.append(turn, at, 'approval', {
            callId: event.callId,
            tool,
            decision: event.decision,
            remember: this.remember,
          })
          if (this.remember) store.allowedTools.add(tool)
          this.remember = false
          this.approval = null
          this.phase = 'thinking'
          break
        }
        case 'tool_start':
          this.phase = 'running_tool'
          store.append(turn, at, 'tool_call', { callId: event.callId, tool: event.name, args: event.input })
          break
        case 'tool_end':
          store.appendToolResult(turn, event)
          break
        case 'error':
          if (event.code === 'compaction_failed') this.compactionFailed = true
          event.message = store.redact(event.message)
          store.append(turn, at, 'error', { message: event.message, code: event.code })
          break
        case 'turn_end': {
          try {
            const changes = await this.changes()
            if (changes.commit) this.publishChanges(turn, changes)
          } catch {
            const message = 'Could not compare the workspace to the checkpoint.'
            store.append(turn, at, 'error', { message })
            this.emit({ type: 'error', message, at })
          }
          if (signal.aborted) event.status = 'interrupted'
          const { status, durationMs, commands, failures, usage } = event
          this.turn = turn
          this.resetRequests()
          this.usage = {
            inputTokens: this.usage.inputTokens + usage.inputTokens,
            outputTokens: this.usage.outputTokens + usage.outputTokens,
            cachedTokens: this.usage.cachedTokens + (usage.cachedTokens ?? 0),
            costUsd: this.usage.costUsd + turnCost,
          }
          if (event.error) event.error = store.redact(event.error)
          this.lastError = event.error ?? null
          this.steers.clear()
          if (status === 'interrupted') {
            store.append(turn, at, 'interrupt', {})
            event.giveBack = this.pending.splice(0)
            for (const item of event.giveBack)
              this.emit({
                type: 'returned',
                at,
                returnId: item.queueId,
                texts: [item.text],
                images: item.images.length,
              })
          }
          this.projectQueue()
          store.append(turn, at, 'turn_end', { status, durationMs, commands, failures, usage, error: event.error })
          if (status === 'interrupted' || status === 'error' || !this.pending.length) this.active = undefined
          this.phase = this.busy ? 'thinking' : 'idle'
          this.changed()
          this.emit(event)
          return status
        }
      }
      this.emit(event)
      if (
        phase !== this.phase ||
        (event.type === 'user' && event.queueId) ||
        (event.type === 'error' && event.code === 'compaction_failed')
      )
        this.changed()
    }
    throw new Error('Turn ended without a final event.')
  }
  private publishChanges(turn: number, changes: Awaited<ReturnType<Snapshots['changes']>>) {
    const at = Date.now()
    this.store.append(turn, at, 'changes', changes)
    this.emit({ type: 'changes', at, ...changes })
  }
  changes() {
    return this.snapshots.changes()
  }
  diff(path: string) {
    return this.snapshots.diff(path)
  }
  async undo() {
    this.ensureOpen()
    if (this.busy || this.undoing) throw new ApiError('session_busy', 'Session is busy.')
    if (!this.snapshots.commit) throw new ApiError('conflict', 'No checkpoint available.')
    this.undoing = this.snapshots.undo()
    try {
      const result = await this.undoing
      this.readRegistry.clear()
      this.publishChanges(this.turn, { commit: this.snapshots.commit, files: [] })
      return result
    } finally {
      this.undoing = undefined
    }
  }

  async destroy(trash = false) {
    if (trash) this.ensureOpen()
    else if (this.closed) return
    this.closed = true
    this.interrupt()
    try {
      await this.settled
      await this.undoing
      if (trash) {
        this.store.trash()
        this.broadcast({ type: 'deleted', at: Date.now() })
      } else this.store.release()
      for (const listener of this.subscribers) listener()
    } catch (err) {
      this.closed = false
      throw err
    }
  }
}
