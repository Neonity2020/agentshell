import { expect, test } from 'bun:test'
import { Pacer } from '../../src/lib/pacer'

test('fractional budget survives frames and never reveals half an emoji', () => {
  const clock = new Pacer(0)
  expect(clock.take('一🌈二', 16)).toBe(0)
  expect(clock.take('一🌈二', 32)).toBe(1)
  expect(clock.take('🌈二', 48)).toBe(2)
  expect(clock.take('二', 64)).toBe(0)
  expect(clock.take('二', 80)).toBe(1)
  expect(clock.take('\ud83c', 112)).toBe(0)
  expect(clock.take('🌈', 113)).toBe(2)
})

test('a backlog catches up faster, while slow and fast draws both yield time to input', () => {
  const clock = new Pacer(100)
  const text = 'x'.repeat(1500)
  expect(clock.take(text, 120)).toBe(20)
  clock.drawn(121, 1)
  expect(clock.take(text, 136)).toBe(0)
  expect(clock.take(text, 137)).toBe(17)
  clock.drawn(157, 20)
  expect(clock.take(text, 216)).toBe(0)
  expect(clock.take(text, 217)).toBe(80)
})

test('skipping bypasses budget and cooldown', () => {
  const clock = new Pacer(0)
  clock.drawn(100, 100)
  expect(clock.take('all🌈', 101, true)).toBe(5)
})
