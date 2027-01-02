import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { ToolCall } from './types'

export const runLimitsSchema = z.strictObject({
  maxDurationSec: z.int().positive().max(86400).nullable().optional(),
  maxFailures: z.int().positive().max(10000).nullable().optional(),
  maxRepeatedToolCalls: z.int().positive().max(1000).nullable().optional(),
})
export type RunLimits = z.infer<typeof runLimitsSchema>
export const DEFAULT_RUN_LIMITS = { maxDurationSec: 1800, maxFailures: 10, maxRepeatedToolCalls: 6 }

export class StopError extends Error {}

function fingerprint(call: ToolCall) {
  const input = call.input
  const args =
    call.name === 'bash' && input && typeof input === 'object' && !Array.isArray(input)
      ? Object.fromEntries(Object.entries(input).filter(([key]) => key !== 'description'))
      : input
  const json = JSON.stringify([call.name, args], (_, value: unknown) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : value,
  )
  return createHash('sha256').update(json).digest('hex')
}

export class RunGovernance {
  readonly limits: Required<RunLimits>
  private failures = 0
  private recent: string[] = []

  constructor(limits?: RunLimits) {
    const {
      maxDurationSec = DEFAULT_RUN_LIMITS.maxDurationSec,
      maxFailures = DEFAULT_RUN_LIMITS.maxFailures,
      maxRepeatedToolCalls = DEFAULT_RUN_LIMITS.maxRepeatedToolCalls,
    } = limits ?? {}
    this.limits = { maxDurationSec, maxFailures, maxRepeatedToolCalls }
  }

  failure() {
    this.failures++
  }

  get remainingFailures() {
    return this.limits.maxFailures === null ? Infinity : Math.max(0, this.limits.maxFailures - this.failures)
  }

  check() {
    if (this.remainingFailures === 0)
      throw new StopError(`Stopped: reached maxFailures=${this.limits.maxFailures} failed attempts in this turn.`)
  }

  admit(call: ToolCall) {
    const limit = this.limits.maxRepeatedToolCalls
    if (limit === null) return
    const key = fingerprint(call)
    const window = Math.max(20, limit * 2)
    if (this.recent.filter((item) => item === key).length >= limit)
      throw new StopError(`Stopped: repeated tool calls reached maxRepeatedToolCalls=${limit} in this turn.`)
    this.recent.push(key)
    if (this.recent.length > window) this.recent.shift()
  }
}
