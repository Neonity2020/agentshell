import { afterAll, afterEach, expect, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { SidebarResizer } from '../../src/components/layout/SidebarResizer'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

GlobalRegistrator.register({ url: 'http://127.0.0.1:7317/' })
globalThis.IS_REACT_ACT_ENVIRONMENT = true

afterAll(() => GlobalRegistrator.unregister())

afterEach(() => {
  document.body.innerHTML = ''
  document.body.className = ''
})

const pointer = (type: string, clientX: number, extra: PointerEventInit = {}) =>
  new PointerEvent(type, { bubbles: true, clientX, button: 0, ...extra })

function mount() {
  const calls: (number | 'reset')[] = []
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  act(() =>
    root.render(
      <SidebarResizer
        width={244}
        min={183}
        max={366}
        fallback={244}
        label="Resize sidebar"
        onResize={(width) => calls.push(width)}
        onReset={() => calls.push('reset')}
      />,
    ),
  )
  const handle = container.querySelector<HTMLElement>('.sidebar-resizer')
  if (!handle) throw new Error('Missing resizer handle.')
  return { handle, calls, unmount: () => act(() => root.unmount()) }
}

test('dragging the separator resizes within bounds and only while the pointer is down', () => {
  const { handle, calls, unmount } = mount()
  expect(handle.getAttribute('aria-orientation')).toBe('vertical')
  expect(handle.getAttribute('aria-valuenow')).toBe('244')
  expect(handle.getAttribute('aria-valuemin')).toBe('183')
  expect(handle.getAttribute('aria-valuemax')).toBe('366')

  act(() => {
    handle.dispatchEvent(pointer('pointerdown', 300))
  })
  expect(document.body.classList.contains('resizing-sidebar')).toBe(true)
  act(() => {
    window.dispatchEvent(pointer('pointermove', 340))
  })
  // Past the upper bound the drag stops at max instead of running away.
  act(() => {
    window.dispatchEvent(pointer('pointermove', 900))
  })
  act(() => {
    window.dispatchEvent(pointer('pointerup', 340))
  })
  expect(calls).toEqual([284, 366])
  expect(document.body.classList.contains('resizing-sidebar')).toBe(false)

  // Moves after release and non-primary buttons must not resize.
  act(() => {
    window.dispatchEvent(pointer('pointermove', 500))
    handle.dispatchEvent(pointer('pointerdown', 300, { button: 2 }))
  })
  expect(calls).toEqual([284, 366])
  unmount()
})

test('keyboard resizing uses 16px steps, 48px with Shift and Home resets', () => {
  const { handle, calls, unmount } = mount()
  const press = (key: string, shiftKey = false) =>
    act(() => {
      handle.dispatchEvent(new KeyboardEvent('keydown', { key, shiftKey, bubbles: true }))
    })

  press('ArrowRight')
  press('ArrowLeft')
  press('ArrowRight', true)
  press('ArrowLeft', true)
  press('Home')
  press('Enter')
  expect(calls).toEqual([260, 228, 292, 196, 244])
  act(() => {
    handle.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
  })
  expect(calls).toEqual([260, 228, 292, 196, 244, 'reset'])
  unmount()
})
