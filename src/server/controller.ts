import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { runTurn } from '../agent/loop'
import { memoryTargets, memoryTool } from '../agent/memory'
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
import { TurnQueue } from './queue'
import { journalToEvents } from './replay'
import { type SessionStore, type StoredState, sessionSummary } from './store'
import { RING_MAX, Subscribers } from './subscribers'
import { WorkspaceLock } from './workspace-lock'

export { RING_MAX }

function usd(value: number) {
  return `$${value < 0.01 ? value.toFixed(4) : value.toFixed(2)}`
}

interface ControllerOptions {
  provider: Provider
  contextWindow: number
  compactionModel?: ModelRef
  compactionProvider?: Provider
  compactionThreshold?: number
  getPersona?: () => RunTurnInput['deps']['persona']
  getWebSearch?: () => ToolDef | undefined
  pricing?: PricingTable
  maxCostUsd?: number
  runLimits?: RunTurnInput['deps']['runLimits']
  shellAccess?: RunTurnInput['deps']['shellAccess']
  requestApproval?: RunTurnInput['requestApproval']
  onEvent?: (event: WireEvent) => void
}
type Entry = Pick<QueuedEntry, 'text' | 'images'> & Partial<QueuedEntry>

function releaseLease(lease: ReturnType<WorkspaceLock['acquire']>) {
  try {
    lease.release()
  } catch (error) {
    // The registry still names this process, so other threads stay locked out; an error here must not become a
    // second turn_end or mask the turn's own result.
    console.warn('[agentshell] Could not release the workspace lease.', error)
  }
}

export class SessionController {
  readonly id: string
  readonly dir: string
  readonly cwd: string
  private readonly snapshots: Snapshots
  private readonly workspace: WorkspaceLock
  private lease?: ReturnType<WorkspaceLock['acquire']>
  private readonly readRegistry = new Map<string, string>()
  private readonly queue = new TurnQueue()
  private readonly subscribers = new Subscribers()
  private active?: AbortController
  private closed = false
  private undoing?: Promise<{ restored: string[]; removed: string[] }>
  private phase: SessionState['phase'] = 'idle'
  private retry: SessionState['retry'] = null
  private approval: ApprovalRequest | null = null
  private decision?: PromiseWithResolvers<boolean>
  private remember = false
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
    this.workspace = new WorkspaceLock(store.home, this.cwd)
    this.snapshots = new Snapshots(store.home, this.cwd, this.dir, turn, store.meta.bot)
    if (status === 'running') this.phase = 'thinking'
  }

  async checkpoint(turn = 0) {
    if (this.lease) {
      this.lease.mark(this.id, turn)
      return this.snapshots.checkpoint(turn, (entries) => this.store.replace('snapshots.json', entries))
    }
    // Creating a conversation need not disturb a running thread or invalidate its undo.
    let lease: ReturnType<WorkspaceLock['acquire']>
    try {
      lease = this.workspace.acquire()
    } catch (error) {
      if (error instanceof ApiError && error.code === 'session_busy') return
      throw error
    }
    try {
      lease.mark(this.id, turn, true)
      await this.snapshots.checkpoint(turn, (entries) => this.store.replace('snapshots.json', entries))
    } finally {
      releaseLease(lease)
    }
  }
  get busy() {
    return !!this.active
  }
  get stopping() {
    return this.active?.signal.aborted ?? false
  }
  get followups() {
    return this.queue.waiting
  }

  state(): SessionState {
    return {
      ...this.store.meta,
      busy: this.busy || this.phase !== 'idle',
      stopping: this.stopping,
      undoAvailable: this.snapshots.commit !== null && this.workspace.canUndo(this.id, this.turn),
      compactionFailed: this.compactionFailed,
      turn: this.turn,
      phase: this.phase,
      usage: this.usage,
      context: { usedTokens: this.contextTokens, windowTokens: this.options.contextWindow },
      queued: this.queue.queued,
      followups: this.queue.followups,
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
    const release = this.subscribers.add(listen)
    signal?.addEventListener('abort', abort, { once: true })
    try {
      // No await between registration and capturing both sides of the replay boundary.
      const seq = this.seq
      const first = this.subscribers.oldest
      const resumed = !!first && after >= first.seq - 1 && after <= seq
      const replay = resumed ? this.subscribers.since(after) : []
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
      release()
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
    this.subscribers.publish(wire)
    this.options.onEvent?.(wire)
  }

  private projectQueue() {
    this.queue.project()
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
    if (!this.queue.remove(queueId)) throw new ApiError('not_found', 'Queued message not found.')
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
    if (this.lease && !this.busy) throw new ApiError('session_busy', 'Workspace is finishing a turn. Retry shortly.')
    if (this.busy) {
      const entry = { text, images, queueId: randomUUID(), at: Date.now() }
      this.queue.push(entry, mode === 'steer')
      this.projectQueue()
      this.emit({ type: 'user', queued: true, queueId: entry.queueId, text, images: images.length, at: entry.at })
      this.changed()
      return { queued: true, queueId: entry.queueId }
    }
    this.lease = this.workspace.acquire()
    this.settled = this.dispatch({ text, images }, this.settled, this.lease)
    return { queued: false }
  }
  private takeSteers() {
    const selected = this.queue.takeSteers()
    this.projectQueue()
    return selected
  }

  private releaseWorkspace(lease: ReturnType<WorkspaceLock['acquire']>) {
    if (this.lease !== lease) return
    // Clear the handle first: a failed release must not wedge this session behind the finishing-turn guard.
    this.lease = undefined
    releaseLease(lease)
  }

  private async dispatch(
    first: Entry,
    previous: Promise<TurnEndStatus>,
    lease: ReturnType<WorkspaceLock['acquire']>,
  ): Promise<TurnEndStatus> {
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
        const following = this.queue.first
        const error = following ? this.store.checkThreadError() : null
        if (!following || error) {
          this.lastError = error ?? this.lastError
          if (error) this.broadcast({ type: 'error', message: error, at: Date.now() })
          this.active = undefined
          this.phase = 'idle'
          this.releaseWorkspace(lease)
          this.changed()
          return status
        }
        this.queue.shift()
        this.projectQueue()
        next = following
      }
    } catch {
      active.abort()
      this.active = undefined
      this.phase = 'idle'
      this.store.rollback()
      this.turn = this.store.state.turn
      this.queue.clearSteers()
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
      this.releaseWorkspace(lease)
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
    const memoryScope = { bot: store.meta.bot, projectId: store.meta.projectId }
    const memory = memoryTool(memoryTargets(store.home, memoryScope), store.redact)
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
      tools: search ? [...TOOLS, memory, search] : [...TOOLS, memory],
      approvalMode,
      signal,
      requestApproval: options.requestApproval ?? (() => approvalPromise ?? Promise.resolve(false)),
      peekSteers: () => this.queue.peekSteers(),
      takeSteers: () => this.takeSteers(),
      deps: {
        home: store.home,
        shellAccess: options.shellAccess,
        drainToolsOnAbort: true,
        runLimits: options.runLimits,
        memory: memoryScope,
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
        // Per turn on purpose: the next message gets a fresh budget, so the session never locks itself out.
        shouldStop: () => {
          const limit = options.maxCostUsd
          if (limit === undefined || turnCost < limit) return
          return `Stopped before the next model call: this turn spent ${usd(turnCost)}, reaching maxCostUsd=${usd(limit)}.`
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
          this.queue.clearSteers()
          if (status === 'interrupted') {
            store.append(turn, at, 'interrupt', {})
            event.giveBack = this.queue.drain()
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
          const finished = status !== 'done' || !this.queue.length
          if (finished) this.active = undefined
          this.phase = this.busy ? 'thinking' : 'idle'
          this.changed()
          if (finished && this.lease) {
            // A turn_end listener may send a new request immediately. Save first, unlock, then publish.
            this.save(status, this.seq + 1)
            this.releaseWorkspace(this.lease)
            this.broadcast(event)
          } else this.emit(event)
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
    this.store.checkThread()
    const lease = this.workspace.acquire()
    try {
      if (!this.workspace.canUndo(this.id, this.turn))
        throw new ApiError('conflict', 'Another thread has used this workspace. Undo is no longer safe.')
      this.undoing = this.snapshots.undo()
      const result = await this.undoing
      this.readRegistry.clear()
      this.publishChanges(this.turn, { commit: this.snapshots.commit, files: [] })
      return result
    } finally {
      lease.release()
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
      this.subscribers.end()
    } catch (err) {
      this.closed = false
      throw err
    }
  }
}
