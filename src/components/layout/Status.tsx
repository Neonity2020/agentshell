import { createContext, type ReactNode, useEffect, useState } from 'react'
import { duration, tokens } from '../../lib/format'
import type { ToolItem, UiState } from '../../lib/reducer'
import type { SessionState, WireEvent } from '../../shared/protocol'
import { Icon } from './Icon'

export const Theme = createContext<'dark' | 'light'>('dark')

export function ContextMeter({
  state,
  compaction,
}: {
  state: SessionState
  compaction?: Extract<WireEvent, { type: 'compaction' }>
}) {
  const { usedTokens, windowTokens } = state.context
  const percent = Math.round((100 * usedTokens) / Math.max(1, windowTokens))
  const label = `${usedTokens.toLocaleString()} / ${windowTokens.toLocaleString()} tokens`
  return (
    <div className="context-meter" title={label} data-high={percent >= 90} data-compacted={!!compaction}>
      <progress aria-label="Context usage" max={windowTokens} value={usedTokens} aria-valuetext={label} />
      <span>{percent}%</span>
      <span className="context-count">
        {tokens(usedTokens)} / {tokens(windowTokens)}
      </span>
      {compaction && (
        <span role="status" className="context-flash">
          {tokens(compaction.beforeTokens)} → {tokens(compaction.afterTokens)}
        </span>
      )}
      {state.compactionFailed && (
        <span className="danger" title="Compaction failed. Full context retained.">
          !
        </span>
      )}
    </div>
  )
}

export function Header({
  title,
  connection,
  children,
}: {
  title: string
  connection: UiState['connection']
  children?: ReactNode
}) {
  return (
    <header className="topbar">
      <strong title={title}>{title}</strong>
      {children}
      <span className="connection" data-status={connection}>
        <span className="dot" />
        {
          { connecting: 'Connecting', live: 'Connected', reconnecting: 'Reconnecting', closed: 'Disconnected' }[
            connection
          ]
        }
      </span>
    </header>
  )
}

export function ConnectionBanner({ connection }: Pick<UiState, 'connection'>) {
  return connection === 'reconnecting' ? (
    <div role="status" className="banner">
      Connection interrupted — reconnecting…
    </div>
  ) : null
}

export function useNow(active: boolean) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!active) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [active])
  return now
}

export function ActivityLine({ ui }: { ui: UiState }) {
  const { state, phaseAt } = ui
  const now = useNow(!!state?.busy)
  if (!state?.busy) return null
  const elapsed = Math.max(0, now - phaseAt)
  const group = ui.items.findLast((item) => item.kind === 'tools' && item.live)
  const tool: ToolItem | undefined =
    group?.kind === 'tools' ? group.items.findLast((item) => item.status === 'running') : undefined
  const remaining = Math.ceil(Math.max(0, (state.retry?.delayMs ?? 0) - elapsed) / 1000)
  const label = state.stopping
    ? 'Stopping…'
    : {
        idle: 'Starting…',
        thinking: 'Thinking',
        running_tool: tool?.title ?? 'Running a command',
        awaiting_approval: 'Waiting for approval',
        retrying: `Retrying in ${remaining}s`,
      }[state.phase]
  return (
    <div className="activity" role="status">
      <span className="dot" />
      <span>{label}</span>
      {duration(elapsed)}
    </div>
  )
}

export function Toasts({ message, dismiss }: { message: string; dismiss: (text: string) => void }) {
  useEffect(() => {
    if (!message) return
    const timer = setTimeout(() => dismiss(''), 3000)
    return () => clearTimeout(timer)
  }, [message, dismiss])
  return message ? (
    <div role="status" className="toast">
      {message}
      <button type="button" aria-label="Dismiss" onClick={() => dismiss('')}>
        <Icon name="close" />
      </button>
    </div>
  ) : null
}
