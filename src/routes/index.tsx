import { createFileRoute } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import { apiFetch } from '../lib/api'
import type { PingResponse } from '../shared/protocol'

type Status = 'connecting' | 'live' | 'down'

function Index() {
  const [status, setStatus] = useState<Status>('connecting')
  const [version, setVersion] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    apiFetch<PingResponse>('/api/ping')
      .then((res) => {
        if (cancelled) return
        setVersion(res.version)
        setStatus('live')
      })
      .catch(() => {
        if (!cancelled) setStatus('down')
      })
    return () => {
      cancelled = true
    }
  }, [])

  return (
    <section className="welcome">
      <h1>AgentShell</h1>
      <p className="muted">A local-first coding agent workbench.</p>
      <p className="muted" data-status={status}>
        {status === 'connecting' && 'Connecting to the local server…'}
        {status === 'live' && `Connected to the local server (version ${version ?? '?'})`}
        {status === 'down' && 'The local server did not answer. Start it with `bun run dev` and open the printed URL.'}
      </p>
    </section>
  )
}

export const Route = createFileRoute('/')({ component: Index })
