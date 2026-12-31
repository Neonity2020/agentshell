import { Link, useNavigate, useParams } from '@tanstack/react-router'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { apiFetch, errorMessage } from '../../lib/api'
import { folder } from '../../lib/format'
import { useMessages } from '../../lib/i18n'
import type { Notice } from '../../lib/messages'
import { notifyFolderSelected, useDesktopCommand, useSessions } from '../../lib/session'
import { okSchema, type SessionSummary } from '../../shared/protocol'
import { Icon } from './Icon'
import { ProjectOptions } from './ProjectOptions'
import { Toasts } from './Status'
import './sidebar.css'

function SessionSearch({ sessions, select }: { sessions: SessionSummary[]; select(id: string): void }) {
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
        aria-label={t.search}
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || event.nativeEvent.isComposing || !matches[0]) return
          event.preventDefault()
          select(matches[0].id)
          void navigate({ to: '/s/$sessionId', params: { sessionId: matches[0].id } })
        }}
      />
      <nav aria-label={t.matching}>
        {matches.map(({ id, title, cwd, bot }) => (
          <Link key={id} to="/s/$sessionId" params={{ sessionId: id }} onClick={() => select(id)}>
            <span>{title || t.newSession}</span>
            <small title={cwd}>{bot ? `Bots · ${bot}` : cwd}</small>
          </Link>
        ))}
        {!matches.length && <p className="muted">{t.noMatches}</p>}
      </nav>
    </>
  )
}

function reveal(link: HTMLAnchorElement | null) {
  link?.scrollIntoView({ block: 'nearest' })
}

export function Sidebar({ open }: { open: boolean }) {
  const t = useMessages()
  const { sessionId } = useParams({ from: '/s/$sessionId', shouldThrow: false }) ?? {}
  const { data: list, isLoading, error, refetch } = useSessions(sessionId)
  const data = list?.sessions ?? []
  const activeBot = data.find((session) => session.id === sessionId)?.bot
  const [expanded, setExpanded] = useState(new Set<string>())
  const collections = Map.groupBy(data, ({ bot }) => bot)
  const projects = Map.groupBy(collections.get(undefined) ?? [], ({ cwd }) => cwd)
  collections.delete(undefined)
  const shortcuts = [
    ['Enter', t.shortcutSend],
    ['Ctrl / ⌘ + Enter', t.shortcutQueue],
    ['Shift + Enter', t.shortcutNewline],
    ['Ctrl / ⌘ + K', t.search],
    ['Ctrl / ⌘ + B', t.toggleSidebar],
    ['Esc', t.shortcutEsc],
    ...(window.agentShell
      ? [
          ['Ctrl / ⌘ + N', t.newBotChat],
          ['Ctrl / ⌘ + O', t.native.openFolder],
          ['Ctrl / ⌘ + ,', t.settings],
        ]
      : []),
  ]
  const navigate = useNavigate()
  const [deleting, setDeleting] = useState('')
  const [toast, setToast] = useState<Notice>('')
  const [modal, setModal] = useState<'search' | 'shortcuts' | 'newProject'>()
  const dialog = useRef<HTMLDialogElement>(null)

  useLayoutEffect(() => {
    if (sessionId && activeBot) setExpanded((current) => new Set(current).add(activeBot))
  }, [sessionId, activeBot])

  function toggle(bot: string) {
    const next = new Set(expanded)
    if (next.has(bot)) next.delete(bot)
    else next.add(bot)
    setExpanded(next)
  }

  function select(id: string) {
    dialog.current?.close()
    // Selecting the current result doesn't change the route or remount the active link.
    if (id !== sessionId) return
    if (activeBot && !expanded.has(activeBot)) toggle(activeBot)
    else reveal(document.querySelector('.sidebar nav a[aria-current="page"]'))
  }

  function startProject(cwd: string) {
    dialog.current?.close()
    notifyFolderSelected(cwd)
    void navigate({ to: '/' })
  }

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

  function sessionRow(session: SessionSummary) {
    const title = session.title || t.newSession
    return (
      <div className="session" key={session.id}>
        <Link
          to="/s/$sessionId"
          params={{ sessionId: session.id }}
          ref={sessionId === session.id ? reveal : undefined}
          title={title}
        >
          {!session.bot && <Icon name="chat" size={14} />}
          <span>{title}</span>
          {session.busy && <span className="dot" title={t.working} />}
        </Link>
        <button
          type="button"
          disabled={!!deleting}
          aria-label={t.deleteSession(title)}
          title={t.trash}
          onClick={() => remove(session)}
        >
          <Icon name="trash" size={14} />
        </button>
      </div>
    )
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
            <Icon name="bot" size={18} /> {t.newBotChat}
          </Link>
          <button className="new-session" type="button" aria-haspopup="dialog" onClick={() => setModal('newProject')}>
            <Icon name="folder" size={18} /> {t.newProject}
          </button>
          <button
            className="search"
            type="button"
            onClick={() => setModal('search')}
            aria-keyshortcuts="Control+k Meta+k"
            title={`${t.search} (Ctrl / ⌘ + K)`}
          >
            <Icon name="search" size={18} /> {t.search}
          </button>
          <nav aria-label={t.sessions}>
            {isLoading && <p>{t.loading}</p>}
            {error && <p>{t.sessionsUnavailable}</p>}
            {list && !data.length && <p>{t.noSessions}</p>}
            {collections.size > 0 && <h2>{t.botCollections}</h2>}
            {Array.from(collections, ([bot, sessions]) => {
              if (!bot) return null
              const isOpen = expanded.has(bot)
              const busy = !isOpen && sessions.some((s) => s.busy)
              return (
                <div className="project bot-collection" key={bot}>
                  <button
                    type="button"
                    aria-expanded={isOpen}
                    aria-label={t.collection(bot, sessions.length)}
                    aria-description={busy ? t.working : undefined}
                    title={sessions[0]?.cwd}
                    onClick={() => toggle(bot)}
                  >
                    <Icon name="bot" size={17} />
                    <span>{bot}</span>
                    {busy && <span className="dot" title={t.working} />}
                    <small>{sessions.length}</small>
                    <Icon name="down" size={14} />
                  </button>
                  {isOpen && sessions.map(sessionRow)}
                </div>
              )
            })}
            {projects.size > 0 && <h2>{t.projects}</h2>}
            {Array.from(projects, ([cwd, sessions]) => (
              <div className="project" key={cwd}>
                <button
                  type="button"
                  title={cwd}
                  aria-label={`${t.newSession} · ${cwd}`}
                  onClick={() => startProject(cwd)}
                >
                  <Icon name="folder" />
                  <span>{folder(cwd)}</span>
                  <Icon name="plus" size={14} />
                </button>
                {sessions.map(sessionRow)}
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
        {modal === 'search' && <SessionSearch sessions={data} select={select} />}
        {modal === 'newProject' && (
          <div className="picker-menu">
            <ProjectOptions projects={[...projects.keys()]} select={startProject} />
          </div>
        )}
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
