import { createContext, type ReactNode, useEffect, useState } from 'react'
import { cost, duration, tokens } from '../../lib/format'
import { useMessages } from '../../lib/i18n'
import { type Notice, noticeText } from '../../lib/messages'
import type { ToolItem, UiState } from '../../lib/reducer'
import type { SessionState, WireEvent } from '../../shared/protocol'
import { Icon } from './Icon'

export const Theme = createContext<'dark' | 'light'>('dark')

export type ThemeMode = 'dark' | 'light' | 'system'

export function parseTheme(value: string | null): ThemeMode {
  return value === 'system' || value === 'light' ? value : 'dark'
}

export const ThemePreference = createContext<{ theme: ThemeMode; setTheme: (value: ThemeMode) => void }>({
  theme: 'dark',
  setTheme: () => {},
})

export function ContextMeter({
  state,
  compaction,
}: {
  state: SessionState
  compaction?: Extract<WireEvent, { type: 'compaction' }>
}) {
  const t = useMessages()
  const { usedTokens, windowTokens } = state.context
  const percent = Math.round((100 * usedTokens) / Math.max(1, windowTokens))
  const spent = state.usage.costUsd > 0 ? cost(state.usage.costUsd) : ''
  const label = `${usedTokens.toLocaleString()} / ${windowTokens.toLocaleString()} tokens${spent ? ` · ${spent}` : ''}`
  return (
    <div className="context-meter" title={label} data-high={percent >= 90} data-compacted={!!compaction}>
      <progress aria-label={t.contextUsage} max={windowTokens} value={usedTokens} aria-valuetext={label} />
      <span>{percent}%</span>
      <span className="context-count">
        {tokens(usedTokens)} / {tokens(windowTokens)}
      </span>
      {spent && <span className="context-cost">{spent}</span>}
      {compaction && (
        <span role="status" className="context-flash">
          {tokens(compaction.beforeTokens)} → {tokens(compaction.afterTokens)}
        </span>
      )}
      {state.compactionFailed && (
        <span className="danger" title={t.compactionFailed}>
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
  const t = useMessages()
  return (
    <header className="topbar">
      <strong title={title}>{title}</strong>
      {children}
      <span className="connection" data-status={connection}>
        <span className="dot" />
        {t.connection[connection]}
      </span>
    </header>
  )
}

export function ConnectionBanner({ connection }: Pick<UiState, 'connection'>) {
  const t = useMessages()
  return connection === 'reconnecting' ? (
    <div role="status" className="banner">
      {t.disconnected}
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
  const t = useMessages()
  const { state, phaseAt } = ui
  const now = useNow(!!state?.busy)
  if (!state?.busy) return null
  const elapsed = Math.max(0, now - phaseAt)
  const group = ui.items.findLast((item) => item.kind === 'tools' && item.live)
  const tool: ToolItem | undefined =
    group?.kind === 'tools' ? group.items.findLast((item) => item.status === 'running') : undefined
  const remaining = Math.ceil(Math.max(0, (state.retry?.delayMs ?? 0) - elapsed) / 1000)
  const label = state.stopping
    ? t.stopping
    : {
        idle: t.starting,
        thinking: t.thinking,
        running_tool: tool?.title ?? t.runningCommand,
        awaiting_approval: t.waiting,
        retrying: t.retrying(remaining),
      }[state.phase]
  return (
    <div className="activity" role="status">
      <span className="dot" />
      <span>{label}</span>
      {duration(elapsed, t)}
    </div>
  )
}

export function Toasts({ message, dismiss }: { message: Notice; dismiss: (text: string) => void }) {
  const t = useMessages()
  useEffect(() => {
    if (!message) return
    const timer = setTimeout(() => dismiss(''), 3000)
    return () => clearTimeout(timer)
  }, [message, dismiss])
  return message ? (
    <div role="status" className="toast">
      {noticeText(t, message)}
      <button type="button" aria-label={t.dismiss} onClick={() => dismiss('')}>
        <Icon name="close" />
      </button>
    </div>
  ) : null
}
