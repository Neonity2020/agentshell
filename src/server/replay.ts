import type { JournalRecord, SessionEvent, WireEvent } from '../shared/protocol'

export function journalToEvents(records: JournalRecord[], windowTokens = 200000): WireEvent[] {
  const history: WireEvent[] = []
  const push = (event: SessionEvent) => history.push({ ...event, seq: history.length + 1 })
  let context: SessionEvent | undefined
  for (const r of records) {
    const at = r.ts
    switch (r.kind) {
      case 'user':
        push({
          type: 'user',
          text: r.text,
          images: r.images?.length,
          attachments: r.images?.length ? r.images : undefined,
          queued: false,
          queueId: r.queueId,
          n: r.turn,
          at,
        })
        break
      case 'reasoning':
        if (r.text) push({ type: 'reasoning', delta: r.text, replay: true, at })
        break
      case 'assistant':
        if (r.text) push({ type: 'text', delta: r.text, replay: true, at })
        if (context) push({ ...context, at })
        context = undefined
        break
      case 'model_call':
        // M1 wrote the completed request immediately before its reasoning and assistant records.
        if (r.status === 'ok' && !r.purpose)
          context = {
            type: 'context',
            usedTokens: r.usedTokens ?? r.inputTokens + r.outputTokens,
            windowTokens: r.windowTokens ?? windowTokens,
            at,
          }
        break
      case 'tool_call': {
        const args = r.args && typeof r.args === 'object' ? r.args : {}
        const description = 'description' in args && typeof args.description === 'string' ? args.description : undefined
        const editsContext =
          r.tool === 'bash' &&
          'command' in args &&
          typeof args.command === 'string' &&
          /transcript\.json|\.state\//.test(args.command)
        push({
          type: 'tool_start',
          callId: r.callId,
          name: r.tool,
          input: r.args,
          description,
          editsContext: editsContext || undefined,
          at,
        })
        break
      }
      case 'tool_result': {
        const { callId, tool, output, isError, status, exitCode, durationMs, outputPath } = r
        push({ type: 'tool_end', callId, name: tool, output, isError, status, exitCode, durationMs, outputPath, at })
        break
      }
      case 'approval':
        push({ type: 'approval_result', callId: r.callId, decision: r.decision, at })
        break
      case 'compaction':
        push({ type: 'compaction', beforeTokens: r.beforeTokens, afterTokens: r.afterTokens, at })
        push({ type: 'context', usedTokens: r.afterTokens, windowTokens: r.windowTokens ?? windowTokens, at })
        break
      case 'changes':
        push({ type: 'changes', files: r.files, commit: r.commit, at })
        break
      case 'error':
        push({ type: 'error', message: r.message, code: r.code, at })
        break
      case 'turn_end': {
        const { status, durationMs, commands, failures, usage, error } = r
        push({
          type: 'turn_end',
          status,
          durationMs,
          commands,
          failures,
          usage: usage ?? { inputTokens: 0, outputTokens: 0 },
          error,
          at,
        })
        context = undefined
        break
      }
    }
  }
  return history
}
