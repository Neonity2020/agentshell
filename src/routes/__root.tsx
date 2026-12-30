import { createRootRoute, Outlet, useNavigate } from '@tanstack/react-router'
import { useEffect, useLayoutEffect, useState } from 'react'
import { Icon } from '../components/layout/Icon'
import { Sidebar } from '../components/layout/Sidebar'
import { Theme } from '../components/layout/Status'
import { notifyFolderSelected, useDesktopCommand } from '../lib/session'

const themeKey = 'agentshell.theme'

function RootComponent() {
  const navigate = useNavigate()
  const [open, setOpen] = useState(() => !window.matchMedia('(max-width: 760px)').matches)
  const [theme, setTheme] = useState(() => {
    const saved = localStorage.getItem(themeKey)
    return saved === 'system' || saved === 'light' ? saved : 'dark'
  })
  const [light, setLight] = useState(false)

  useLayoutEffect(() => {
    const desktop = window.agentShell?.platform
    if (!desktop) return
    document.documentElement.dataset.desktop = desktop
    return () => {
      delete document.documentElement.dataset.desktop
    }
  }, [])

  useLayoutEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: light)')
    function apply() {
      const current = theme === 'system' ? (media.matches ? 'light' : 'dark') : theme
      document.documentElement.dataset.theme = current
      setLight(current === 'light')
    }
    apply()
    localStorage.setItem(themeKey, theme)
    if (theme !== 'system') return
    media.addEventListener('change', apply)
    return () => media.removeEventListener('change', apply)
  }, [theme])

  useEffect(() => {
    function handleToggle(event: KeyboardEvent) {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'b' || event.isComposing) return
      if (document.querySelector('dialog[open]')) return
      event.preventDefault()
      setOpen((current) => !current)
    }
    document.addEventListener('keydown', handleToggle)
    return () => document.removeEventListener('keydown', handleToggle)
  }, [])

  useDesktopCommand('toggle-sidebar', () => setOpen((current) => !current))
  useDesktopCommand('settings', () => {
    void navigate({ to: '/settings' })
  })
  useDesktopCommand('new-session', () => {
    void navigate({ to: '/' }).then(() => {
      requestAnimationFrame(() => document.querySelector('textarea')?.focus())
    })
  })
  useDesktopCommand('open-folder', () => {
    void window.agentShell
      ?.pickFolder()
      .then((path) => {
        if (!path) return
        window.agentShell?.rememberFolder(path)
        notifyFolderSelected(path)
        void navigate({ to: '/' })
      })
      .catch(() => console.warn('Could not open the folder picker.'))
  })

  return (
    <div className="shell" data-sidebar={open ? 'open' : 'closed'}>
      <Sidebar open={open} theme={theme} setTheme={setTheme} />
      <main>
        <button
          type="button"
          className="toggle"
          aria-label="Toggle sidebar"
          aria-expanded={open}
          aria-controls="sidebar"
          onClick={() => setOpen(!open)}
        >
          <Icon name="sidebar" size={19} />
        </button>
        <Theme.Provider value={light ? 'light' : 'dark'}>
          <Outlet />
        </Theme.Provider>
      </main>
    </div>
  )
}

export const Route = createRootRoute({ component: RootComponent })
