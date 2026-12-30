import { createRootRoute, Outlet } from '@tanstack/react-router'
import { useLayoutEffect, useState } from 'react'
import { Icon } from '../components/layout/Icon'
import { Sidebar } from '../components/layout/Sidebar'
import { Theme } from '../components/layout/Status'

const themeKey = 'agentshell.theme'

function RootComponent() {
  const [open, setOpen] = useState(() => !window.matchMedia('(max-width: 760px)').matches)
  const [theme, setTheme] = useState(() => {
    const saved = localStorage.getItem(themeKey)
    return saved === 'system' || saved === 'light' ? saved : 'dark'
  })
  const [light, setLight] = useState(false)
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

  return (
    <div className="shell">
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
