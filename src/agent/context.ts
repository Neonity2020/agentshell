import type { Message, Part } from './types'

export const OUTPUT_LIMIT = 30_000

export function estimateTokens(messages: Message[]): number {
  let total = 0
  for (const message of messages) {
    for (const part of message.parts) {
      if (part.type === 'image') total += 1500
      else {
        const text =
          part.type === 'tool_result'
            ? part.output
            : part.type === 'tool_call'
              ? part.name + JSON.stringify(part.input)
              : part.text
        total += Math.ceil(text.length / 4)
      }
    }
  }
  return total
}

export function truncateToolOutput(
  output: string,
  { limit = OUTPUT_LIMIT, outputPath }: { limit?: number; outputPath: string },
): string {
  if (output.length <= limit) return output
  const head = Math.min(20_000, Math.floor((limit * 2) / 3))
  const tail = Math.max(0, Math.min(9500, limit - head - 500))
  const note = `\n[… ${output.length - head - tail} chars truncated; full output: ${outputPath} …]\n`
  return (output.slice(0, head) + note + output.slice(output.length - tail)).slice(0, limit)
}

export function compactionCut(transcript: Message[], _turnStart: number): number | null {
  for (let cut = transcript.length - 4; cut >= 1; cut--) {
    const next = transcript[cut]
    if (next && (next.role === 'assistant' || !next.parts.some((part) => part.type === 'tool_result'))) return cut
  }
  return null
}

export function applyCompaction(transcript: Message[], turnStart: number, cut: number, summary: string): void {
  const request = transcript[turnStart]
  const parts: Part[] = [{ type: 'text', text: `[Summary of earlier conversation]\n${summary}` }]
  if (cut > turnStart && request) {
    parts.push({ type: 'text', text: '\nCurrent request (verbatim):\n' }, ...request.parts)
  }
  transcript.splice(0, cut, { role: 'user', parts })
}
