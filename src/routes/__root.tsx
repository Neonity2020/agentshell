import { createRootRoute, Link, Outlet } from '@tanstack/react-router'

function RootComponent() {
  return (
    <div className="shell">
      <header className="shell-header">
        <Link to="/" className="brand">
          AgentShell
        </Link>
        <nav>
          <Link to="/settings">Settings</Link>
        </nav>
      </header>
      <main className="shell-main">
        <Outlet />
      </main>
    </div>
  )
}

export const Route = createRootRoute({ component: RootComponent })
