import { expect, test } from 'bun:test'
import {
  clampSidebarWidth,
  defaultSidebarWidth,
  parseSidebarWidth,
  sidebarWidthBounds,
} from '../../src/lib/sidebar-width'

test('sidebar width follows the responsive default and caps growth at 50%', () => {
  // Wide windows use the 244px default; the narrow media query switches to min(220px, 42vw).
  expect(defaultSidebarWidth(1280)).toBe(244)
  expect(defaultSidebarWidth(761)).toBe(213)
  expect(defaultSidebarWidth(760)).toBe(220)
  expect(defaultSidebarWidth(375)).toBe(158)
  expect(sidebarWidthBounds(1280)).toEqual({ default: 244, min: 183, max: 366 })
  expect(sidebarWidthBounds(375)).toEqual({ default: 158, min: 119, max: 237 })
})

test('sidebar width clamps drags to the current viewport range', () => {
  expect(clampSidebarWidth(20, 1280)).toBe(183)
  expect(clampSidebarWidth(500, 1280)).toBe(366)
  expect(clampSidebarWidth(300.4, 1280)).toBe(300)
  // A width saved on a wide window is clamped when the viewport narrows.
  expect(clampSidebarWidth(366, 375)).toBe(237)
})

test('stored sidebar widths reject empty, non-numeric and non-positive values', () => {
  expect(parseSidebarWidth(null)).toBeNull()
  expect(parseSidebarWidth('')).toBeNull()
  expect(parseSidebarWidth('wide')).toBeNull()
  expect(parseSidebarWidth('0')).toBeNull()
  expect(parseSidebarWidth('-12')).toBeNull()
  expect(parseSidebarWidth('Infinity')).toBeNull()
  expect(parseSidebarWidth('301.6')).toBe(302)
})
