import { Link, useNavigate } from '@tanstack/react-router'
import { useEffect, useRef, useState } from 'react'
import { apiFetch, errorMessage } from '../../lib/api'
import { folder } from '../../lib/format'
import { useDesktopCommand, useSessions } from '../../lib/session'
import { okSchema, type SessionSummary } from '../../shared/protocol'
import { Icon } from './Icon'
import { Toasts } from './Status'
import './sidebar.css'

const baseShortcuts = [
  ['Enter', 'Send or steer the current turn'],
  ['Ctrl / ⌘ + Enter', 'Queue a follow-up while busy'],
  ['Shift + Enter', 'Insert a new line'],
  ['Ctrl / ⌘ + K', 'Search recent sessions'],
  ['Ctrl / ⌘ + B', 'Toggle sidebar'],
  ['Esc', 'Close a dialog or panel, then stop the current turn'],
]
const desktopShortcuts = [
  ['Ctrl / ⌘ + N', 'New session'],
  ['Ctrl / ⌘ + O', 'Open folder'],
  ['Ctrl / ⌘ + ,', 'Settings'],
]

function SessionSearch({ sessions, close }: { sessions: SessionSummary[]; close(): void }) {
  const [query, setQuery] = useState('')
  const navigate = useNavigate()
  const term = query.toLowerCase().trim()
  const matches = sessions.filter(({ title, cwd }) => `${title} ${cwd}`.toLowerCase().includes(term))
  return (
    <>
      <input
        type="search"
        placeholder="Filter by title or project path"
        aria-label="Search recent sessions"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || event.nativeEvent.isComposing || !matches[0]) return
          event.preventDefault()
          close()
          void navigate({ to: '/s/$sessionId', params: { sessionId: matches[0].id } })
        }}
      />
      <nav aria-label="Matching sessions">
        {matches.map(({ id, title, cwd }) => (
          <Link key={id} to="/s/$sessionId" params={{ sessionId: id }} onClick={close}>
            <span>{title || 'New session'}</span>
            <small>{cwd}</small>
          </Link>
        ))}
        {!matches.length && <p className="muted">No matching sessions</p>}
      </nav>
    </>
  )
}

export function Sidebar({ open, theme, setTheme }: { open: boolean; theme: string; setTheme(value: string): void }) {
  const { data, isLoading, error, refetch } = useSessions()
  const projects = Map.groupBy(data ?? [], (session) => session.cwd)
  const navigate = useNavigate()
  const [deleting, setDeleting] = useState('')
  const [toast, setToast] = useState('')
  const [modal, setModal] = useState<'Search sessions' | 'Keyboard shortcuts'>()
  const dialog = useRef<HTMLDialogElement>(null)

  useDesktopCommand('search', () => {
    if (!document.querySelector('dialog[open]')) setModal('Search sessions')
  })

  useEffect(() => {
    function search(event: KeyboardEvent) {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'k' || event.isComposing) return
      event.preventDefault()
      if (!document.querySelector('dialog[open]')) setModal('Search sessions')
    }
    document.addEventListener('keydown', search)
    return () => document.removeEventListener('keydown', search)
  }, [])

  useEffect(() => {
    if (!modal) return
    dialog.current?.showModal()
    dialog.current?.querySelector('input')?.focus()
  }, [modal])

  async function remove({ id, title }: SessionSummary) {
    if (!window.confirm(`Move “${title || 'New session'}” to trash? This stops any running turn in that session.`))
      return
    setDeleting(id)
    try {
      await apiFetch(`/api/sessions/${encodeURIComponent(id)}`, okSchema, { method: 'DELETE' })
      if (location.pathname === `/s/${id}`) await navigate({ to: '/', replace: true })
      await refetch()
    } catch (cause) {
      setToast(errorMessage(cause))
    } finally {
      setDeleting('')
    }
  }

  return (
    <>
      {open && (
        <aside className="sidebar" id="sidebar">
          <Link to="/" className="brand">
            <span className="brand-icon">
              <Icon name="mark" size={19} />
            </span>
            AgentShell
          </Link>
          <Link to="/" className="new-session">
            <Icon name="plus" size={18} /> New session
          </Link>
          <button
            className="search"
            type="button"
            onClick={() => setModal('Search sessions')}
            aria-keyshortcuts="Control+k Meta+k"
            title="Search sessions (Ctrl / ⌘ + K)"
          >
            <Icon name="search" size={18} /> Search sessions
          </button>
          <h2>Recent sessions</h2>
          <nav aria-label="Recent sessions">
            {isLoading && <p>Loading…</p>}
            {error && <p>Sessions unavailable</p>}
            {data?.length === 0 && <p>No sessions yet</p>}
            {Array.from(projects, ([cwd, sessions]) => (
              <div className="project" key={cwd}>
                <div title={cwd}>
                  <Icon name="folder" />
                  <span>{folder(cwd)}</span>
                </div>
                {sessions.map((session) => (
                  <div className="session" key={session.id}>
                    <Link to="/s/$sessionId" params={{ sessionId: session.id }} title={session.title}>
                      <Icon name="chat" size={14} />
                      <span>{session.title || 'New session'}</span>
                      {session.busy && <span className="dot" title="Working" />}
                    </Link>
                    <button
                      type="button"
                      disabled={!!deleting}
                      aria-label={`Delete ${session.title || 'New session'}`}
                      title="Move to trash"
                      onClick={() => remove(session)}
                    >
                      <Icon name="trash" size={14} />
                    </button>
                  </div>
                ))}
              </div>
            ))}
          </nav>
          <div className="sidebar-footer">
            <Link to="/settings" className="settings-link">
              <Icon name="settings" size={18} />
              Settings
            </Link>
            <button
              type="button"
              title="Keyboard shortcuts"
              aria-label="Keyboard shortcuts"
              onClick={() => setModal('Keyboard shortcuts')}
            >
              <Icon name="keyboard" size={18} />
            </button>
          </div>
          <label className="theme">
            Theme
            <select aria-label="Theme" value={theme} onChange={(event) => setTheme(event.target.value)}>
              <option value="dark">Dark</option>
              <option value="light">Light</option>
              <option value="system">System</option>
            </select>
          </label>
        </aside>
      )}
      <dialog ref={dialog} className="sidebar-dialog" aria-label={modal} onClose={() => setModal(undefined)}>
        <header>
          <h2>{modal}</h2>
          <button type="button" aria-label="Close dialog" onClick={() => dialog.current?.close()}>
            <Icon name="close" />
          </button>
        </header>
        {modal === 'Search sessions' && <SessionSearch sessions={data ?? []} close={() => dialog.current?.close()} />}
        {modal === 'Keyboard shortcuts' && (
          <dl>
            {(window.agentShell ? [...baseShortcuts, ...desktopShortcuts] : baseShortcuts).map(([key, action]) => (
              <div key={key}>
                <dt>
                  <kbd>{key}</kbd>
                </dt>
                <dd>{action}</dd>
              </div>
            ))}
          </dl>
        )}
      </dialog>
      <Toasts message={toast} dismiss={setToast} />
    </>
  )
}
