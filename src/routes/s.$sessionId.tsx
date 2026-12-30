import { createFileRoute } from '@tanstack/react-router'

function Session() {
  const { sessionId } = Route.useParams()
  return (
    <section>
      <h1>Session {sessionId}</h1>
      <p className="muted">The conversation view arrives with milestone M3.</p>
    </section>
  )
}

export const Route = createFileRoute('/s/$sessionId')({ component: Session })
