export const SIDEBAR_WIDTH_KEY = 'agentshell.sidebar-width'

// Mirrors the `.sidebar` flex-basis in styles.css; keep the breakpoint and factors in sync with the media query.
const NARROW_VIEWPORT = 760
const MIN_RATIO = 0.75
const MAX_RATIO = 1.5

export function defaultSidebarWidth(viewport: number) {
  const width = viewport <= NARROW_VIEWPORT ? Math.min(220, 0.42 * viewport) : Math.min(244, 0.28 * viewport)
  return Math.round(width)
}

export function sidebarWidthBounds(viewport: number) {
  const fallback = defaultSidebarWidth(viewport)
  return {
    default: fallback,
    min: Math.round(fallback * MIN_RATIO),
    max: Math.round(fallback * MAX_RATIO),
  }
}

export function clampSidebarWidth(width: number, viewport: number) {
  const { min, max } = sidebarWidthBounds(viewport)
  return Math.min(max, Math.max(min, Math.round(width)))
}

export function parseSidebarWidth(raw: string | null) {
  if (raw === null || raw.trim() === '') return null
  const value = Number(raw)
  return Number.isFinite(value) && value > 0 ? Math.round(value) : null
}
