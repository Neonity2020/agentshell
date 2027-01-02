import { type KeyboardEvent, useEffect, useRef, useState } from 'react'

const KEY_STEP = 16
const COARSE_KEY_STEP = 48

export function SidebarResizer({
  width,
  min,
  max,
  fallback,
  label,
  onResize,
  onReset,
}: {
  width: number
  min: number
  max: number
  fallback: number
  label: string
  onResize(width: number): void
  onReset(): void
}) {
  const [dragging, setDragging] = useState(false)
  const origin = useRef({ x: 0, width: 0 })
  const resize = useRef(onResize)
  resize.current = onResize

  useEffect(() => {
    if (!dragging) return
    const clamp = (value: number) => Math.min(max, Math.max(min, Math.round(value)))
    function move(event: PointerEvent) {
      resize.current(clamp(origin.current.width + event.clientX - origin.current.x))
    }
    function stop() {
      setDragging(false)
    }
    document.body.classList.add('resizing-sidebar')
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', stop)
    window.addEventListener('pointercancel', stop)
    return () => {
      document.body.classList.remove('resizing-sidebar')
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', stop)
      window.removeEventListener('pointercancel', stop)
    }
  }, [dragging, max, min])

  function key(event: KeyboardEvent<HTMLDivElement>) {
    const step = event.shiftKey ? COARSE_KEY_STEP : KEY_STEP
    let next: number | null = null
    if (event.key === 'ArrowLeft') next = width - step
    else if (event.key === 'ArrowRight') next = width + step
    else if (event.key === 'Home') next = fallback
    if (next === null) return
    event.preventDefault()
    onResize(Math.min(max, Math.max(min, next)))
  }

  return (
    <hr
      className="sidebar-resizer"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={width}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={0}
      data-dragging={dragging}
      title={label}
      onPointerDown={(event) => {
        if (event.button !== 0) return
        event.preventDefault()
        origin.current = { x: event.clientX, width }
        setDragging(true)
      }}
      onDoubleClick={onReset}
      onKeyDown={key}
    />
  )
}
