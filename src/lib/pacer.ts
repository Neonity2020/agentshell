import { type RefObject, useLayoutEffect, useRef } from 'react'
import { flushSync } from 'react-dom'

const MIN_CPS = 45
const CATCHUP_S = 1.5
const MAX_FRAME_MS = 16
const SLOWDOWN_FACTOR = 3

export class Pacer {
  private budget = 0
  private next = 0

  constructor(private last: number) {}

  take(text: string, now: number, skip = false) {
    if (skip) return text.length
    if (now < this.next) return 0
    this.budget += (Math.max(MIN_CPS, text.length / CATCHUP_S) * (now - this.last)) / 1000
    this.last = now
    let count = 0
    while (this.budget >= 1 && count < text.length) {
      const point = text.codePointAt(count) ?? 0
      // A delta may itself end between the halves of a surrogate pair.
      if (point >= 0xd800 && point <= 0xdbff && count + 1 === text.length) break
      count += point > 0xffff ? 2 : 1
      this.budget--
    }
    return count
  }

  drawn(now: number, duration: number) {
    this.next = now + Math.max(MAX_FRAME_MS, SLOWDOWN_FACTOR * duration)
  }
}

export function usePacer(log: RefObject<HTMLElement | null>, pending: string, reveal: (count: number) => void) {
  const buffer = useRef('')
  const active = !!pending
  useLayoutEffect(() => {
    buffer.current = pending
  }, [pending])

  // Keep the clock and fractional budget across incoming chunks, even on a very busy stream.
  useLayoutEffect(() => {
    if (!active) return
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)')
    const pacer = new Pacer(performance.now())
    const item = log.current?.querySelector('.assistant[data-streaming]')
    let frame: number
    function draw() {
      frame = requestAnimationFrame(draw)
      const now = performance.now()
      const selection = window.getSelection()
      const selected = item && selection && !selection.isCollapsed && selection.containsNode(item, true)
      const skip = motion.matches || !!selected || !!item?.closest('details:not([open])')
      const count = pacer.take(buffer.current, now, skip)
      if (!count) return
      flushSync(() => reveal(count))
      const end = performance.now()
      pacer.drawn(end, end - now)
    }
    if (motion.matches) reveal(buffer.current.length)
    else frame = requestAnimationFrame(draw)
    return () => cancelAnimationFrame(frame)
  }, [active, log, reveal])
}
