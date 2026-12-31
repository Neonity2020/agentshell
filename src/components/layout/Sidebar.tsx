import { Link, useNavigate } from '@tanstack/react-router'
import { useEffect, useRef, useState } from 'react'
import { apiFetch, errorMessage } from '../../lib/api'
import { folder } from '../../lib/format'
import { useMessages } from '../../lib/i18n'
import type { Notice } from '../../lib/messages'
import { notifyFolderSelected, useDesktopCommand, useSessions } from '../../lib/session'
import { okSchema, type SessionSummary } from '../../shared/protocol'
import { Icon } from './Icon'
import { Toasts } from './Status'
import './sidebar.css'

function SessionSearch({ sessions, close }: { sessions: SessionSummary[]; close(): void }) {
  const t = useMessages()
  const [query, setQuery] = useState('')
  const navigate = useNavigate()
  const term = query.toLowerCase().trim()
  const matches = sessions.filter(({ title, cwd, bot }) => `${title} ${bot ?? ''} ${cwd}`.toLowerCase().includes(term))
  return (
    <>
      <input
        type="search"
        placeholder={t.filter}
        aria-label={t.searchRecent}
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || event.nativeEvent.isComposing || !matches[0]) return
          event.preventDefault()
          close()
          void navigate({ to: '/s/$sessionId', params: { sessionId: matches[0].id } })
        }}
      />
      <nav aria-label={t.matching}>
        {matches.map(({ id, title, cwd, bot }) => (
          <Link key={id} to="/s/$sessionId" params={{ sessionId: id }} onClick={close}>
            <span>{title || t.newSession}</span>
            <small title={cwd}>{bot ? `Bots · ${bot}` : cwd}</small>
          </Link>
        ))}
        {!matches.length && <p className="muted">{t.noMatches}</p>}
      </nav>
    </>
  )
}

export function Sidebar({ open }: { open: boolean }) {
  const t = useMessages()
  const { data: list, isLoading, error, refetch } = useSessions()
  const data = list?.sessions
  const shortcuts = [
    ['Enter', t.shortcutSend],
    ['Ctrl / ⌘ + Enter', t.shortcutQueue],
    ['Shift + Enter', t.shortcutNewline],
    ['Ctrl / ⌘ + K', t.searchRecent],
    ['Ctrl / ⌘ + B', t.toggleSidebar],
    ['Esc', t.shortcutEsc],
    ...(window.agentShell
      ? [
          ['Ctrl / ⌘ + N', t.newSession],
          ['Ctrl / ⌘ + O', t.openFolder],
          ['Ctrl / ⌘ + ,', t.settings],
        ]
      : []),
  ]
  const projects = Map.groupBy(data ?? [], (session) => session.cwd)
  const navigate = useNavigate()
  const [deleting, setDeleting] = useState('')
  const [toast, setToast] = useState<Notice>('')
  const [modal, setModal] = useState<'search' | 'shortcuts'>()
  const dialog = useRef<HTMLDialogElement>(null)

  useDesktopCommand('search', () => {
    if (!document.querySelector('dialog[open]')) setModal('search')
  })

  useEffect(() => {
    function search(event: KeyboardEvent) {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'k' || event.isComposing) return
      event.preventDefault()
      if (!document.querySelector('dialog[open]')) setModal('search')
    }
    document.addEventListener('keydown', search)
    return () => document.removeEventListener('keydown', search)
  }, [])

  useEffect(() => {
    if (!modal) return
    dialog.current?.showModal()
    dialog.current?.querySelector('input')?.focus()
  }, [modal])

  async function remove({ id, title, bot }: SessionSummary) {
    const confirm = bot ? t.trashBot : t.confirmTrash
    if (!window.confirm(confirm(title || t.newSession))) return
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
          <Link to="/" className="new-session" onClick={() => notifyFolderSelected('')}>
            <Icon name="plus" size={18} /> {t.newSession}
          </Link>
          <button
            className="search"
            type="button"
            onClick={() => setModal('search')}
            aria-keyshortcuts="Control+k Meta+k"
            title={`${t.search} (Ctrl / ⌘ + K)`}
          >
            <Icon name="search" size={18} /> {t.search}
          </button>
          <h2>{t.recent}</h2>
          <nav aria-label={t.recent}>
            {isLoading && <p>{t.loading}</p>}
            {error && <p>{t.sessionsUnavailable}</p>}
            {data?.length === 0 && <p>{t.noSessions}</p>}
            {Array.from(projects, ([cwd, sessions]) => (
              <div className="project" key={cwd}>
                <div title={cwd}>
                  <Icon name={sessions[0]?.bot ? 'bot' : 'folder'} />
                  <span>{sessions[0]?.bot ? `Bots · ${sessions[0].bot}` : folder(cwd)}</span>
                </div>
                {sessions.map((session) => (
                  <div className="session" key={session.id}>
                    <Link to="/s/$sessionId" params={{ sessionId: session.id }} title={session.title}>
                      <Icon name="chat" size={14} />
                      <span>{session.title || t.newSession}</span>
                      {session.busy && <span className="dot" title={t.working} />}
                    </Link>
                    <button
                      type="button"
                      disabled={!!deleting}
                      aria-label={t.deleteSession(session.title || t.newSession)}
                      title={t.trash}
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
              {t.settings}
            </Link>
            <button type="button" title={t.shortcuts} aria-label={t.shortcuts} onClick={() => setModal('shortcuts')}>
              <Icon name="keyboard" size={18} />
            </button>
          </div>
        </aside>
      )}
      <dialog
        ref={dialog}
        className="sidebar-dialog"
        aria-label={modal && t[modal]}
        onClose={() => setModal(undefined)}
      >
        <header>
          <h2>{modal && t[modal]}</h2>
          <button type="button" aria-label={t.closeDialog} onClick={() => dialog.current?.close()}>
            <Icon name="close" />
          </button>
        </header>
        {modal === 'search' && <SessionSearch sessions={data ?? []} close={() => dialog.current?.close()} />}
        {modal === 'shortcuts' && (
          <dl>
            {shortcuts.map(([key, action]) => (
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
