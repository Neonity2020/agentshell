import { z } from 'zod'
import type { ModelRef, Usage } from './types'

const rate = z.number().finite().nonnegative()
export const modelPriceSchema = z.strictObject({
  inputPerM: rate.optional(),
  outputPerM: rate.optional(),
  cachedPerM: rate.optional(),
  cacheWritePerM: rate.optional(),
})
export type ModelPrice = z.infer<typeof modelPriceSchema>

export const pricingTableSchema = z.record(
  z
    .string()
    .trim()
    .min(1)
    .refine((key) => !Object.hasOwn(Object.prototype, key)),
  modelPriceSchema,
)
export type PricingTable = z.infer<typeof pricingTableSchema>

// Leave default rates empty rather than guessing vendor pricing; unconfigured models report $0.
export const DEFAULT_PRICING: Readonly<PricingTable> = {}

export function resolveModelPrice(model: ModelRef, table?: PricingTable): ModelPrice | undefined {
  const key = `${model.provider}/${model.id}`
  if (table && Object.hasOwn(table, key)) return table[key]
  if (Object.hasOwn(DEFAULT_PRICING, key)) return DEFAULT_PRICING[key]
  return undefined
}

export function calculateCostUsd(model: ModelRef, usage: Usage, table?: PricingTable): number {
  const price = resolveModelPrice(model, table)
  if (!price) return 0
  // Spec §7.1: inputTokens already includes cached read and cache write tokens.
  const totalInput = Math.max(0, usage.inputTokens)
  const cached = Math.min(totalInput, Math.max(0, usage.cachedTokens ?? 0))
  const cacheWrite = Math.min(totalInput - cached, Math.max(0, usage.cacheWriteTokens ?? 0))
  const uncached = totalInput - cached - cacheWrite
  const output = Math.max(0, usage.outputTokens)
  const inputRate = price.inputPerM ?? 0
  const outputRate = price.outputPerM ?? 0
  const cachedRate = price.cachedPerM ?? inputRate
  const cacheWriteRate = price.cacheWritePerM ?? inputRate
  const usd =
    (uncached * inputRate + cached * cachedRate + cacheWrite * cacheWriteRate + output * outputRate) / 1_000_000
  return Number.isFinite(usd) ? usd : 0
}
