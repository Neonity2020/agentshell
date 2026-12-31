import { createRootRoute, Outlet, useNavigate } from '@tanstack/react-router'
import { useEffect, useLayoutEffect, useMemo, useState } from 'react'
import { Icon } from '../components/layout/Icon'
import { Sidebar } from '../components/layout/Sidebar'
import { parseTheme, Theme, type ThemeMode, ThemePreference } from '../components/layout/Status'
import { Language, useMessages } from '../lib/i18n'
import { notifyFolderSelected, useDesktopCommand } from '../lib/session'
import { type Locale, localeSchema } from '../shared/protocol'

const themeKey = 'agentshell.theme'

function RootComponent() {
  const [locale, setLocale] = useState<Locale | undefined>(window.agentShell?.onLocale ? undefined : 'en')
  useEffect(() => window.agentShell?.onLocale?.((value) => setLocale(localeSchema.safeParse(value).data ?? 'en')), [])
  useLayoutEffect(() => {
    if (locale) document.documentElement.lang = locale
  }, [locale])
  return locale ? (
    <Language.Provider value={locale}>
      <AppShell />
    </Language.Provider>
  ) : null
}

function AppShell() {
  const t = useMessages()
  const navigate = useNavigate()
  const [open, setOpen] = useState(() => !window.matchMedia('(max-width: 760px)').matches)
  const [theme, setTheme] = useState<ThemeMode>(() => parseTheme(localStorage.getItem(themeKey)))
  const themePreference = useMemo(() => ({ theme, setTheme }), [theme])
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
      <Sidebar open={open} />
      <main>
        <button
          type="button"
          className="toggle"
          aria-label={t.toggleSidebar}
          aria-expanded={open}
          aria-controls="sidebar"
          onClick={() => setOpen(!open)}
        >
          <Icon name="sidebar" size={19} />
        </button>
        <ThemePreference.Provider value={themePreference}>
          <Theme.Provider value={light ? 'light' : 'dark'}>
            <Outlet />
          </Theme.Provider>
        </ThemePreference.Provider>
      </main>
    </div>
  )
}

export const Route = createRootRoute({ component: RootComponent })
