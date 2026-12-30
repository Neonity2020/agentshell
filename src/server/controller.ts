import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { MAX_STEPS, runTurn } from '../agent/loop'
import { TOOLS } from '../agent/tools/registry'
import type { Provider, RunTurnInput } from '../agent/types'
import type { LoopEvent, QueuedEntry, TurnEndStatus, WireEvent } from '../shared/protocol'
import type { SessionStore } from './store'

interface ControllerOptions {
  provider: Provider
  contextWindow: number
  requestApproval: RunTurnInput['requestApproval']
  onEvent: (event: WireEvent) => void
}

export class SessionController {
  private readonly readRegistry = new Map<string, string>()
  private readonly pending: QueuedEntry[] = []
  private readonly steers = new Set<string>()
  private active?: AbortController
  private turn = 0
  private contextTokens = 0
  seq = 0
  settled: Promise<TurnEndStatus> = Promise.resolve('done')

  constructor(
    readonly store: SessionStore,
    private readonly options: ControllerOptions,
  ) {}
  get busy() {
    return this.active !== undefined
  }
  get stopping() {
    return this.active?.signal.aborted ?? false
  }
  get followups() {
    return this.pending.filter((entry) => !this.steers.has(entry.queueId))
  }

  interrupt() {
    this.active?.abort()
  }

  send(text: string, images: QueuedEntry['images'] = [], mode: 'steer' | 'queue' = 'steer'): void {
    if (!text.trim() && !images.length) throw new Error('A message or image is required.')
    if (this.busy) {
      const entry = { text, images, queueId: randomUUID(), at: Date.now() }
      this.pending.push(entry)
      if (mode === 'steer') this.steers.add(entry.queueId)
      this.emit({ type: 'user', queued: true, queueId: entry.queueId, text, images: images.length, at: entry.at })
      return
    }
    this.settled = this.dispatch({ text, images }, this.settled)
  }

  private takeSteers() {
    if (!this.steers.size) return []
    const selected = this.pending.filter((entry) => this.steers.has(entry.queueId))
    this.pending.splice(0, this.pending.length, ...this.followups)
    this.steers.clear()
    return selected
  }

  private emit(event: LoopEvent) {
    this.options.onEvent({ ...event, seq: ++this.seq })
  }

  private async dispatch(first: Pick<QueuedEntry, 'text' | 'images'>, previous: Promise<TurnEndStatus>) {
    let next: Pick<QueuedEntry, 'text' | 'images'> & Partial<QueuedEntry> = first
    const active = new AbortController()
    this.active = active
    try {
      // A turn_end listener can send again before the previous metadata write finishes.
      await previous
      for (;;) {
        const status = await this.run(next, active.signal)
        if (this.active !== active) return status
        await setImmediate()
        const following = this.pending.shift()
        if (!following) return status
        next = following
      }
    } finally {
      if (this.active === active) this.active = undefined
    }
  }

  private async run(
    entry: Pick<QueuedEntry, 'text' | 'images'> & Partial<QueuedEntry>,
    signal: AbortSignal,
  ): Promise<TurnEndStatus> {
    const { store, options } = this
    const { model, cwd, approvalMode } = store.meta
    const turn = ++this.turn
    if (turn === 1) store.meta.title = Array.from(entry.text).slice(0, 60).join('')
    const state = () => ({ turn, seq: this.seq, lastContextTokens: this.contextTokens })
    await store.saveState({ ...state(), status: 'running' })
    const events = runTurn({
      sessionDir: store.dir,
      cwd,
      transcript: store.transcript,
      userText: entry.text,
      images: entry.images,
      model,
      provider: options.provider,
      tools: TOOLS,
      approvalMode,
      signal,
      requestApproval: options.requestApproval,
      takeSteers: () => this.takeSteers(),
      deps: {
        home: store.home,
        turn,
        contextWindow: options.contextWindow,
        readRegistry: this.readRegistry,
        outputDir: join(store.dir, 'outputs'),
        maxSteps: MAX_STEPS,
        now: Date.now,
        persist: () => store.persist(),
        beforeModel: () => store.reload(),
        onModelCall: (usage, status, latencyMs) =>
          store.append(turn, Date.now(), 'model_call', { model, ...usage, status, latencyMs }),
      },
    })
    let text = ''
    let reasoning = ''
    let approvalTool = ''
    for await (const event of events) {
      const { at } = event
      switch (event.type) {
        case 'user': {
          if (!event.queueId && entry.queueId) event.queueId = entry.queueId
          const images = store.transcript
            .at(-1)
            ?.parts.filter((p) => p.type === 'image')
            .map((p) => p.path)
          store.append(turn, at, 'user', {
            text: event.text,
            images,
            queued: Boolean(event.queueId),
            queueId: event.queueId,
          })
          break
        }
        case 'text':
          text += event.delta
          break
        case 'reasoning':
          reasoning += event.delta
          break
        case 'block_end':
          if (reasoning) store.append(turn, at, 'reasoning', { text: reasoning })
          store.append(turn, at, 'assistant', { text })
          text = ''
          reasoning = ''
          break
        case 'context':
          this.contextTokens = event.usedTokens
          break
        case 'approval_request':
          approvalTool = event.name
          break
        case 'approval_result':
          store.append(turn, at, 'approval', { callId: event.callId, tool: approvalTool, decision: event.decision })
          break
        case 'tool_start':
          store.append(turn, at, 'tool_call', { callId: event.callId, tool: event.name, args: event.input })
          break
        case 'tool_end': {
          const { callId, name, output, isError, status, exitCode, durationMs, outputPath } = event
          store.append(turn, at, 'tool_result', {
            callId,
            tool: name,
            output,
            isError,
            status,
            exitCode,
            durationMs: durationMs ?? 0,
            outputPath,
            truncated: Boolean(outputPath),
          })
          break
        }
        case 'error':
          store.append(turn, at, 'error', { message: event.message, code: event.code })
          break
        case 'turn_end': {
          const { status, durationMs, commands, failures, usage } = event
          this.steers.clear()
          if (status === 'interrupted') {
            store.append(turn, at, 'interrupt', {})
            event.giveBack = this.pending.splice(0)
            for (const item of event.giveBack)
              options.onEvent({
                type: 'returned',
                seq: ++this.seq,
                at,
                returnId: item.queueId,
                texts: [item.text],
                images: item.images.length,
              })
          }
          store.append(turn, at, 'turn_end', { status, durationMs, commands, failures, usage })
          if (status === 'interrupted' || status === 'error' || !this.pending.length) this.active = undefined
          this.emit(event)
          await store.saveState({ ...state(), status, lastError: event.error })
          return status
        }
      }
      this.emit(event)
    }
    throw new Error('Turn ended without a final event.')
  }
}
