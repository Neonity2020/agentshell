import { expect, test } from 'bun:test'
import { calculateCostUsd, pricingTableSchema, resolveModelPrice } from '../../src/agent/pricing'

const model = { provider: 'demo', id: 'chat' }

test('unknown models default to zero cost and prototype keys are ignored', () => {
  expect(calculateCostUsd(model, { inputTokens: 1_000_000, outputTokens: 1_000_000 })).toBe(0)
  expect(resolveModelPrice({ provider: 'toString', id: 'x' }, {})).toBeUndefined()
  expect(calculateCostUsd({ provider: 'constructor', id: 'y' }, { inputTokens: 1000, outputTokens: 1000 }, {})).toBe(0)
  const protoKey = { provider: 'a', id: 'b' }
  const table = Object.create({ 'a/b': { inputPerM: 9, outputPerM: 9 } })
  expect(resolveModelPrice(protoKey, table)).toBeUndefined()
  expect(calculateCostUsd(protoKey, { inputTokens: 1_000_000, outputTokens: 0 }, table)).toBe(0)
})

test('calculateCostUsd bills uncached, cached read, cache write and output tokens accurately', () => {
  const table = {
    'demo/chat': { inputPerM: 3, outputPerM: 15, cachedPerM: 0.3, cacheWritePerM: 3.75 },
  }
  const usd = calculateCostUsd(
    model,
    { inputTokens: 1_000_000, cachedTokens: 600_000, cacheWriteTokens: 200_000, outputTokens: 100_000 },
    table,
  )
  // (200k * 3 + 600k * 0.3 + 200k * 3.75 + 100k * 15) / 1e6 = 0.6 + 0.18 + 0.75 + 1.5
  expect(usd).toBeCloseTo(3.03, 10)
})

test('omitted cache rates fall back to inputPerM and partial entries default missing rates to zero', () => {
  const fallback = { 'demo/chat': { inputPerM: 2, outputPerM: 8 } }
  expect(
    calculateCostUsd(
      model,
      { inputTokens: 500_000, cachedTokens: 200_000, cacheWriteTokens: 100_000, outputTokens: 250_000 },
      fallback,
    ),
  ).toBeCloseTo(3, 10)
  expect(
    calculateCostUsd(model, { inputTokens: 500_000, outputTokens: 500_000 }, { 'demo/chat': { inputPerM: 2 } }),
  ).toBe(1)
  expect(
    calculateCostUsd(model, { inputTokens: 500_000, outputTokens: 500_000 }, { 'demo/chat': { outputPerM: 2 } }),
  ).toBe(1)
})

test('over-reported cache tokens clamp without producing negative cost', () => {
  const table = { 'demo/chat': { inputPerM: 4, outputPerM: 10, cachedPerM: 1, cacheWritePerM: 5 } }
  expect(
    calculateCostUsd(
      model,
      { inputTokens: 100_000, cachedTokens: 150_000, cacheWriteTokens: 50_000, outputTokens: 0 },
      table,
    ),
  ).toBeCloseTo(0.1, 10)
  expect(calculateCostUsd(model, { inputTokens: -10, outputTokens: -5, cachedTokens: -1 }, table)).toBe(0)
})

test('pricingTableSchema rejects negative, non-finite, unknown fields and prototype keys', () => {
  expect(pricingTableSchema.safeParse({ 'demo/chat': { inputPerM: 0, outputPerM: 1.5 } }).success).toBe(true)
  expect(pricingTableSchema.safeParse({ 'demo/chat': { inputPerM: -0.1 } }).success).toBe(false)
  expect(pricingTableSchema.safeParse({ 'demo/chat': { outputPerM: Number.POSITIVE_INFINITY } }).success).toBe(false)
  expect(pricingTableSchema.safeParse({ 'demo/chat': { cachedPerM: Number.NaN } }).success).toBe(false)
  expect(pricingTableSchema.safeParse({ 'demo/chat': { inputPerM: 1, extra: 2 } }).success).toBe(false)
  expect(pricingTableSchema.safeParse({ '': { inputPerM: 1 } }).success).toBe(false)
  expect(pricingTableSchema.safeParse({ toString: { inputPerM: 1 } }).success).toBe(false)
  expect(pricingTableSchema.safeParse({ constructor: { inputPerM: 1 } }).success).toBe(false)
})
