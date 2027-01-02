import { randomUUID } from 'node:crypto'
import { mkdir, realpath, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { TurnEndStatus } from '../shared/protocol'
import { requiresFreshApproval } from '../shared/protocol'
import { applyCompaction, compact, compactionCut, estimateTokens, OUTPUT_LIMIT, truncateToolOutput } from './context'
import { openExtensions } from './extensions'
import { RunGovernance, StopError } from './governance'
import { memoryPrompt, memoryTargets } from './memory'
import { buildContextBlock, buildSystemPrompt } from './prompt'
import { toolJsonSchemas } from './tools/registry'
import {
  type LoopEvent,
  type Message,
  type ModelRequest,
  type Part,
  ProviderError,
  type RunTurnInput,
  type ToolCall,
  type ToolDef,
  type ToolResult,
  type ToolResultPart,
  type Usage,
} from './types'

export function closeOpenToolCalls(transcript: Message[], status: 'interrupted', reason: string): ToolResultPart[] {
  const last = transcript.at(-1)
  const assistant = last?.role === 'assistant' ? last : transcript.at(-2)
  if (assistant?.role !== 'assistant') return []
  const calls = assistant.parts.filter((p) => p.type === 'tool_call')
  if (!calls.length) return []
  const parts = last?.role === 'user' ? last.parts : []
  const existing = new Map(parts.filter((p) => p.type === 'tool_result').map((p) => [p.callId, p]))
  const unanswered = calls.filter((call) => !existing.has(call.callId))
  if (!unanswered.length) return []
  const results = unanswered.map<ToolResultPart>(({ callId, name }) => ({
    type: 'tool_result',
    callId,
    name,
    isError: true,
    status,
    output: reason,
  }))
  if (last?.role === 'user') {
    for (const result of results) existing.set(result.callId, result)
    last.parts = [
      ...calls.flatMap((call) => existing.get(call.callId) ?? []),
      ...parts.filter((p) => p.type !== 'tool_result'),
    ]
  } else transcript.push({ role: 'user', parts: results })
  return results
}

async function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted()
  const stop = Promise.withResolvers<never>()
  const abort = () => stop.reject(signal.reason)
  signal.addEventListener('abort', abort, { once: true })
  try {
    return await Promise.race([promise, stop.promise])
  } finally {
    signal.removeEventListener('abort', abort)
  }
}

function errorText(err: unknown) {
  return err instanceof Error ? err.message : 'Unexpected error'
}

// A tool that ignores cancellation must not hold the workspace lease forever, so the wait is bounded.
const DRAIN_TIMEOUT_MS = 30_000

async function drains(pending: Promise<void>[], ms: number) {
  if (!pending.length) return true
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), ms)
  })
  const done = Promise.all(pending).then(
    () => true,
    () => true,
  )
  try {
    return await Promise.race([done, timeout])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

export function addUsage(total: Usage, usage: Usage) {
  total.inputTokens += usage.inputTokens
  total.outputTokens += usage.outputTokens
  if (usage.cachedTokens !== undefined) total.cachedTokens = (total.cachedTokens ?? 0) + usage.cachedTokens
  if (usage.cacheWriteTokens !== undefined)
    total.cacheWriteTokens = (total.cacheWriteTokens ?? 0) + usage.cacheWriteTokens
}

async function* modelStep(
  input: RunTurnInput,
  request: () => ModelRequest,
  total: Usage,
  governance: RunGovernance,
  checkModel: () => void,
): AsyncGenerator<LoopEvent, { calls: ToolCall[]; usedTokens: number }> {
  const { provider, signal, deps, transcript } = input
  const { now } = deps
  let attempt = 0
  let stripped = false
  for (;;) {
    signal.throwIfAborted()
    const started = now()
    yield { type: 'model_call', turn: deps.turn ?? 1, at: started }
    const parts: Part[] = []
    let reasoning: Extract<Part, { type: 'reasoning' }> | undefined
    let usage: Usage = { inputTokens: 0, outputTokens: 0 }
    try {
      signal.throwIfAborted()
      const stream = provider.stream(request())[Symbol.asyncIterator]()
      let done = false
      try {
        while (!done) {
          signal.throwIfAborted()
          const result = await abortable(stream.next(), signal)
          if (result.done) throw new ProviderError('The model stream ended unexpectedly.', { retryable: !parts.length })
          const event = result.value
          switch (event.type) {
            case 'text_delta': {
              const last = parts.at(-1)
              if (last?.type === 'text') last.text += event.text
              else parts.push({ type: 'text', text: event.text })
              yield { type: 'text', delta: event.text, at: now() }
              break
            }
            case 'reasoning_delta':
            case 'reasoning_end': {
              if (!reasoning) {
                reasoning = { type: 'reasoning', text: '' }
                parts.push(reasoning)
              }
              if (event.type === 'reasoning_delta') {
                reasoning.text += event.text
                yield { type: 'reasoning', delta: event.text, at: now() }
              } else {
                if (event.providerData) reasoning.providerData = event.providerData
                reasoning = undefined
              }
              break
            }
            case 'tool_call':
              if (parts.some((p) => p.type === 'tool_call' && p.callId === event.callId))
                throw new Error('Duplicate tool call ID')
              parts.push(event)
              break
            case 'usage':
              usage = event.usage
              break
            case 'done':
              done = true
              break
          }
        }
      } finally {
        // A provider may still be awaiting a chunk after cancellation.
        if (signal.aborted) void stream.return?.().catch(() => undefined)
        else if (stream.return) await abortable(stream.return(), signal)
      }
    } catch (err) {
      addUsage(total, usage)
      deps.onModelCall?.(usage, signal.aborted ? 'aborted' : 'error', now() - started)
      if (parts.length) {
        transcript.push({ role: 'assistant', parts, at: started })
        yield { type: 'block_end', at: now() }
      }
      if (signal.aborted) throw err
      governance.failure()
      governance.check()
      if (parts.length || !(err instanceof ProviderError)) throw err
      if (!stripped && err.opts.status === 400 && /reasoning|thinking|signature|encrypted/i.test(err.message)) {
        stripped = true
        for (const msg of transcript) {
          for (const part of msg.parts) if (part.type === 'reasoning') delete part.providerData
        }
        yield { type: 'error', message: 'The model rejected reasoning metadata. Retrying without it.', at: now() }
        await deps.persist?.()
        checkModel()
        continue
      }
      if (!err.opts.retryable || attempt >= (deps.retryMax ?? 3)) throw err
      checkModel()
      const delayMs = err.opts.retryAfterMs ?? Math.min(30000, 1000 * 2 ** attempt) + Math.floor(Math.random() * 501)
      attempt++
      yield { type: 'retry', attempt, delayMs, reason: err.message, at: now() }
      signal.throwIfAborted()
      if (deps.sleep) await abortable(deps.sleep(delayMs, signal), signal)
      else await delay(delayMs, undefined, { signal })
      await deps.beforeModel?.()
      continue
    }
    addUsage(total, usage)
    transcript.push({ role: 'assistant', parts, at: started })
    const usedTokens = usage.inputTokens ? usage.inputTokens + usage.outputTokens : estimateTokens(transcript)
    deps.onModelCall?.(usage, 'ok', now() - started, usedTokens)
    if (attempt) yield { type: 'retry_end', at: now() }
    yield { type: 'block_end', at: now() }
    yield {
      type: 'context',
      usedTokens,
      windowTokens: deps.contextWindow,
      at: now(),
    }
    return { calls: parts.filter((p) => p.type === 'tool_call'), usedTokens }
  }
}

interface Job {
  call: ToolCall
  tool: ToolDef
  value: unknown
}
type End = Extract<LoopEvent, { type: 'tool_end' }>

async function execute(
  job: Job,
  input: RunTurnInput,
  readRegistry: Map<string, string>,
  emit: (event: LoopEvent) => void,
): Promise<ToolResult> {
  const { tool, value, call } = job
  const { sessionDir, cwd, signal, deps, requestApproval } = input
  const start = deps.now()
  try {
    signal.throwIfAborted()
    const result = await tool.execute(value, {
      sessionId: basename(sessionDir),
      sessionDir,
      shellAccess: deps.shellAccess,
      cwd,
      callId: call.callId,
      readRegistry,
      signal,
      emit,
      requestApproval,
    })
    result.output = result.output.replaceAll('\r\n', '\n')
    if (result.output.length > OUTPUT_LIMIT) {
      const dir = deps.outputDir
      if (resolve(dir) !== resolve(sessionDir, 'outputs')) throw new Error('Invalid output directory')
      await mkdir(dir, { recursive: true, mode: 0o700 })
      if ((await realpath(dir)) !== join(await realpath(sessionDir), 'outputs'))
        throw new Error('Invalid output directory')
      const id = /^[a-zA-Z0-9_.-]{1,180}$/.test(call.callId) ? call.callId : randomUUID()
      let file = `${id}.txt`
      const save = () => writeFile(join(dir, file), result.output, { mode: 0o600, flag: 'wx' })
      try {
        await save()
      } catch (err) {
        if (!(err instanceof Error && 'code' in err && err.code === 'EEXIST')) throw err
        file = `${randomUUID()}.txt`
        await save()
      }
      result.outputPath = `outputs/${file}`
      result.output = truncateToolOutput(result.output, { outputPath: result.outputPath })
    }
    return { ...result, durationMs: deps.now() - start }
  } catch (err) {
    return { output: errorText(err), isError: true, durationMs: deps.now() - start }
  }
}

function toolEnd({ name, callId }: ToolCall | ToolResultPart, result: ToolResult, at: number): End {
  const { isError = false, status = isError ? 'error' : 'ok', output, exitCode, outputPath, durationMs = 0 } = result
  return { type: 'tool_end', name, callId, isError, status, output, exitCode, outputPath, durationMs, at }
}

async function* runBatch(
  calls: ToolCall[],
  input: RunTurnInput,
  readRegistry: Map<string, string>,
): AsyncGenerator<LoopEvent> {
  const {
    tools,
    signal,
    approvalMode,
    requestApproval,
    deps: { now },
  } = input
  const events: LoopEvent[] = []
  let wake = Promise.withResolvers<void>()
  const emit = (event: LoopEvent) => {
    events.push(event)
    wake.resolve()
  }
  const results = new Map<ToolCall, ToolResult>()
  const pending: Promise<void>[] = []
  try {
    for (const call of calls) {
      if (signal.aborted) break
      const { name, callId } = call
      const tool = tools.find((t) => t.name === name)
      const parsed = tool?.schema.safeParse(call.input)
      if (!tool || !parsed?.success) {
        const reason =
          parsed?.error?.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join(', ') ?? 'Unknown tool'
        results.set(call, { output: `Invalid input: ${reason}`, isError: true, status: 'invalid_input' })
        continue
      }
      const value = parsed.data
      const description =
        value && typeof value === 'object' && 'description' in value && typeof value.description === 'string'
          ? value.description
          : tool.displayName
      const req = { name, callId, input: value, description }
      if (
        approvalMode === 'ask' &&
        !tool.readOnly &&
        (requiresFreshApproval(name) || !input.deps.allowedTools?.has(name))
      ) {
        yield { type: 'approval_request', ...req, at: now() }
        signal.throwIfAborted()
        const allowed = await abortable(requestApproval(req, signal), signal)
        yield { type: 'approval_result', callId, decision: allowed ? 'allow' : 'deny', at: now() }
        if (!allowed) {
          results.set(call, { output: 'Error: the user denied this action.', isError: true, status: 'denied' })
          continue
        }
      }
      const editsContext =
        name === 'bash' &&
        value &&
        typeof value === 'object' &&
        'command' in value &&
        typeof value.command === 'string' &&
        /transcript\.json|\.state\//.test(value.command)
      yield { type: 'tool_start', ...req, editsContext: editsContext ? true : undefined, at: now() }
      if (signal.aborted) break
      pending.push(
        execute({ call, tool, value }, input, readRegistry, emit).then((result) => {
          if (!signal.aborted) results.set(call, result)
          wake.resolve()
        }),
      )
    }
    // A cancelled sibling must not discard a result that already finished.
    while (results.size < calls.length || events.length) {
      await abortable(wake.promise, signal)
      wake = Promise.withResolvers<void>()
      for (const event of events.splice(0)) yield event
    }
  } catch (err) {
    if (!signal.aborted) throw err
    // The host must not release a workspace lease while a cancelled mutation is still unwinding.
    if (input.deps.drainToolsOnAbort && !(await drains(pending, input.deps.drainTimeoutMs ?? DRAIN_TIMEOUT_MS)))
      yield {
        type: 'error',
        code: 'drain_timeout',
        at: now(),
        message: 'A cancelled tool did not stop in time. Its workspace may still be in use.',
      }
  }
  for (const call of calls) {
    const result = results.get(call)
    if (result) yield toolEnd(call, result, now())
  }
  signal.throwIfAborted()
}

export async function* runTurn(input: RunTurnInput): AsyncGenerator<LoopEvent> {
  const governance = new RunGovernance(input.deps.runLimits)
  const seconds = governance.limits.maxDurationSec
  const deadline = new AbortController()
  const signal = AbortSignal.any([input.signal, deadline.signal])
  const timer =
    seconds === null
      ? undefined
      : setTimeout(
          () => deadline.abort(new StopError(`Stopped: reached maxDurationSec=${seconds} seconds in this turn.`)),
          seconds * 1000,
        )
  try {
    yield* runGovernedTurn({ ...input, signal }, governance)
  } finally {
    clearTimeout(timer)
  }
}

async function* runGovernedTurn(input: RunTurnInput, governance: RunGovernance): AsyncGenerator<LoopEvent> {
  const { deps, transcript, signal, cwd } = input
  const { now } = deps
  const start = now()
  const usage: Usage = { inputTokens: 0, outputTokens: 0 }
  const readRegistry = deps.readRegistry ?? new Map<string, string>()
  let status: TurnEndStatus = 'done'
  let error: string | undefined
  let stopReason: string | undefined
  let commands = 0
  let failures = 0
  function userMessage(text: string, images: RunTurnInput['images'], at: number): Message {
    const parts: Part[] = text ? [{ type: 'text', text }] : []
    for (const image of images ?? []) parts.push({ type: 'image', ...image })
    return { role: 'user', parts, at }
  }
  function user(text: string, images: RunTurnInput['images'], at: number, queueId?: string): LoopEvent {
    transcript.push(userMessage(text, images, at))
    return { type: 'user', text, images: images?.length, at, n: deps.turn ?? 1, queueId, queued: false }
  }
  try {
    await deps.beforeModel?.()
    yield user(input.userText, input.images, start)
    if (deps.persona instanceof Error) throw deps.persona
    const original = transcript.at(-1)
    let lastUsed = deps.lastContextTokens ?? 0
    let compactionFailed = false
    const home = deps.home ?? process.env.AGENTSHELL_HOME ?? dirname(dirname(input.sessionDir))
    const memory = await memoryPrompt(memoryTargets(home, deps.memory))
    const context = await buildContextBlock(cwd, home, start, memory, deps.shellAccess ?? 'workspace', signal)
    signal.throwIfAborted()
    await using extensions = await openExtensions(deps.extensions, cwd, input.userText, signal)
    const tools = [...input.tools, ...extensions.tools]
    const shellPolicy = deps.shellAccess
      ? `\nShell access: ${deps.shellAccess}. Workspace mode is isolated and may deny commands; disabled mode cannot run commands; full mode is explicitly trusted and is not sandboxed.\n`
      : ''
    const system = buildSystemPrompt(cwd, deps.persona) + shellPolicy + extensions.prompt
    const schemas = toolJsonSchemas(tools)
    function request(): ModelRequest {
      const messages = transcript.slice()
      const first = messages[0]
      if (first?.role === 'user')
        messages[0] = { ...first, parts: [{ type: 'text', text: `${context}\n` }, ...first.parts] }
      const cacheHints =
        input.model.provider === 'anthropic'
          ? { system: true, tools: true, messagesAt: [messages.length - 1] }
          : undefined
      return { system, messages, tools: schemas, signal, cacheHints }
    }
    for (let step = 1; ; step++) {
      const checkModel = () => {
        signal.throwIfAborted()
        governance.check()
        const stop = deps.shouldStop?.({ steps: step - 1, commands, failures, usage: { ...usage } })
        if (stop) throw new StopError(stop)
      }
      // Check before spending or consuming another steer.
      checkModel()
      if (step > 1) await deps.beforeModel?.()
      else await deps.persist?.()
      signal.throwIfAborted()
      // A steer can trigger compaction, but the summary may exhaust the budget before the main request.
      const pending = input.peekSteers?.().map((m) => userMessage(m.text, m.images, m.at)) ?? []
      const beforeTokens = Math.max(lastUsed, estimateTokens(transcript) + estimateTokens(pending))
      const threshold = (deps.compactionThreshold ?? 0.7) * deps.contextWindow
      if (!compactionFailed && beforeTokens > threshold && original) {
        const turnStart = transcript.indexOf(original)
        const cut = compactionCut(transcript, turnStart)
        if (cut !== null) {
          const prefix = transcript.slice(0, cut)
          signal.throwIfAborted()
          const started = now()
          let summaryUsage: Usage = { inputTokens: 0, outputTokens: 0 }
          const result = await abortable(
            compact(deps.compactionProvider ?? input.provider, prefix, signal, (reported) => {
              summaryUsage = reported
            }),
            signal,
          ).catch(() => null)
          addUsage(usage, summaryUsage)
          deps.onModelCall?.(
            summaryUsage,
            signal.aborted ? 'aborted' : result?.summary ? 'ok' : 'error',
            now() - started,
            undefined,
            'compaction',
          )
          signal.throwIfAborted()
          await deps.beforeModel?.()
          signal.throwIfAborted()
          if (!result?.summary) {
            governance.failure()
            compactionFailed = true
            yield {
              type: 'error',
              code: 'compaction_failed',
              at: now(),
              message: 'Could not summarize this conversation. Continuing with the original history.',
            }
          } else if (prefix.every((message, i) => transcript[i] === message)) {
            // Reloading replaces message objects. A stale summary cannot overwrite newer history.
            applyCompaction(transcript, turnStart, cut, result.summary, original)
            await deps.persist?.()
            const afterTokens = estimateTokens(transcript)
            const at = now()
            yield { type: 'compaction', beforeTokens, afterTokens, at }
            yield { type: 'context', usedTokens: afterTokens, windowTokens: deps.contextWindow, at }
          }
          checkModel()
        }
      }
      const steers = input.takeSteers()
      for (const steer of steers) yield user(steer.text, steer.images, steer.at, steer.queueId)
      if (steers.length) await deps.persist?.()
      const { calls, usedTokens } = yield* modelStep(input, request, usage, governance, checkModel)
      lastUsed = usedTokens
      signal.throwIfAborted()
      if (!calls.length) break
      const results: Message = { role: 'user', parts: [], at: now() }
      transcript.push(results)
      for (let i = 0; i < calls.length; ) {
        signal.throwIfAborted()
        governance.check()
        const begin = i
        const readOnly = (index: number) => tools.some((tool) => tool.name === calls[index]?.name && tool.readOnly)
        const batchSize = readOnly(begin) ? Math.min(4, governance.remainingFailures) : 1
        let stop: StopError | undefined
        for (; i < calls.length && i < begin + batchSize && (i === begin || readOnly(i)); i++) {
          try {
            const call = calls[i]
            if (call) governance.admit(call)
          } catch (err) {
            if (!(err instanceof StopError)) throw err
            stop = err
            break
          }
        }
        for await (const event of runBatch(calls.slice(begin, i), { ...input, tools }, readRegistry)) {
          if (event.type === 'tool_end') {
            const { name, callId, output, status, isError } = event
            results.parts.push({ type: 'tool_result', name, callId, output, status, isError })
            commands++
            if (isError) {
              failures++
              governance.failure()
            }
          }
          yield event
        }
        if (stop) throw stop
        governance.check()
      }
      await deps.persist?.()
    }
  } catch (err) {
    const reason = signal.aborted ? signal.reason : err
    if (signal.aborted && !(reason instanceof StopError)) status = 'interrupted'
    else {
      status = 'error'
      error = errorText(reason)
      if (reason instanceof StopError) stopReason = error
      yield { type: 'error', message: error, code: reason instanceof StopError ? 'stopped' : undefined, at: now() }
    }
  }
  for (const result of closeOpenToolCalls(transcript, 'interrupted', stopReason ?? 'Tool call interrupted.')) {
    commands++
    failures++
    yield toolEnd(result, result, now())
  }
  try {
    await deps.persist?.()
  } catch (err) {
    status = 'error'
    const message = errorText(err)
    if (message !== error) yield { type: 'error', message, at: now() }
    error = message
  }
  yield { type: 'turn_end', status, error, commands, failures, usage, durationMs: now() - start, at: now() }
}
