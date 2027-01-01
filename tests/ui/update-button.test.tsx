import { afterAll, afterEach, expect, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { act, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { UpdateButton } from '../../src/components/layout/UpdateButton'
import { Language } from '../../src/lib/i18n'
import type { DesktopUpdate } from '../../src/lib/session'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

GlobalRegistrator.register({ url: 'http://127.0.0.1:7317/' })
globalThis.IS_REACT_ACT_ENVIRONMENT = true

afterAll(() => GlobalRegistrator.unregister())

afterEach(() => {
  window.agentShell = undefined
  document.body.innerHTML = ''
})

function bridge() {
  const state = {
    listeners: new Set<(update: DesktopUpdate) => void>(),
    subscribed: 0,
    unsubscribed: 0,
    installs: 0,
  }
  window.agentShell = {
    platform: 'darwin',
    onLocale: () => () => {},
    setLocale: () => {},
    pickFolder: async () => undefined,
    lastFolder: async () => undefined,
    rememberFolder: () => {},
    onCommand: () => () => {},
    notify: () => {},
    attention: () => {},
    readDraft: async () => undefined,
    saveDraft: () => {},
    onUpdate: (listener) => {
      state.subscribed++
      state.listeners.add(listener)
      return () => {
        state.unsubscribed++
        state.listeners.delete(listener)
      }
    },
    installUpdate: async () => {
      state.installs++
    },
  }
  return state
}

function mount(node: ReactNode = <UpdateButton />) {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  act(() => root.render(node))
  return { container, unmount: () => act(() => root.unmount()) }
}

const deliver = (listeners: Set<(update: DesktopUpdate) => void>, update: unknown) =>
  act(() => {
    for (const listener of [...listeners]) listener(update as DesktopUpdate)
  })

test('stays hidden without a desktop bridge or a ready update', () => {
  const bare = mount()
  expect(bare.container.innerHTML).toBe('')
  bare.unmount()

  const state = bridge()
  const view = mount()
  expect(state.subscribed).toBe(1)
  expect(view.container.querySelector('button')).toBeNull()
})

test('shows the ready version, installs on click and hides again when it disappears', () => {
  const state = bridge()
  const view = mount()

  deliver(state.listeners, null)
  expect(view.container.querySelector('button')).toBeNull()

  deliver(state.listeners, { version: '1.24.0' })
  const button = view.container.querySelector('button')
  expect(button?.textContent).toBe('Update to 1.24.0')
  expect(button?.getAttribute('aria-label')).toBe('Update to 1.24.0')
  expect(button?.getAttribute('title')).toBe('AgentShell 1.24.0 is ready to install.')

  act(() => button?.click())
  expect(state.installs).toBe(1)

  deliver(state.listeners, null)
  expect(view.container.querySelector('button')).toBeNull()
})

test('uses the active language, ignores malformed payloads and unsubscribes on unmount', () => {
  const state = bridge()
  const view = mount(
    <Language.Provider value="zh-CN">
      <UpdateButton />
    </Language.Provider>,
  )

  deliver(state.listeners, { version: 1 })
  deliver(state.listeners, '1.24.0')
  expect(view.container.querySelector('button')).toBeNull()

  deliver(state.listeners, { version: '1.24.0' })
  const button = view.container.querySelector('button')
  expect(button?.textContent).toBe('更新到 1.24.0')
  expect(button?.getAttribute('title')).toBe('AgentShell 1.24.0 已准备好安装。')

  view.unmount()
  expect(state.unsubscribed).toBe(1)
})
