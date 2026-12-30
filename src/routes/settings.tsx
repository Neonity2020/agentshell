import { createFileRoute } from '@tanstack/react-router'

function Settings() {
  return (
    <section>
      <h1>Settings</h1>
      <p className="muted">Model, approval mode and context threshold arrive with milestone M4.</p>
    </section>
  )
}

export const Route = createFileRoute('/settings')({ component: Settings })
