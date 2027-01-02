import { Link, useNavigate, useParams } from '@tanstack/react-router'
import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { apiFetch, errorMessage } from '../../lib/api'
import { Language, useMessages } from '../../lib/i18n'
import type { Notice } from '../../lib/messages'
import { projectMessages } from '../../lib/project-messages'
import { notifyProjectSelected, useDesktopCommand, useRegisterProject, useSessions } from '../../lib/session'
import { clampSidebarWidth, parseSidebarWidth, SIDEBAR_WIDTH_KEY, sidebarWidthBounds } from '../../lib/sidebar-width'
import { okSchema, type Project, type SessionSummary } from '../../shared/protocol'
import { Icon } from './Icon'
import { ProjectManager, type Selection } from './ProjectManager'
import { ProjectOptions } from './ProjectOptions'
import { SidebarResizer } from './SidebarResizer'
import { Toasts } from './Status'
import { UpdateButton } from './UpdateButton'
import './sidebar.css'

function SessionSearch({
  sessions,
  projects,
  select,
}: {
  sessions: SessionSummary[]
  projects: Project[]
  select(id: string): void
}) {
  const t = useMessages()
  const [query, setQuery] = useState('')
  const navigate = useNavigate()
  const term = query.toLowerCase().trim()
  const names = new Map(projects.map(({ id, name }) => [id, name]))
  const matches = sessions.filter(({ title, cwd, bot, projectId }) =>
    `${title} ${bot ?? names.get(projectId ?? '') ?? ''} ${cwd}`.toLowerCase().includes(term),
  )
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
        {matches.map(({ id, title, cwd, bot, projectId }) => (
          <Link key={id} to="/s/$sessionId" params={{ sessionId: id }} onClick={() => select(id)}>
            <span>{title || t.newSession}</span>
            <small title={cwd}>{bot ? `Bots · ${bot}` : `${names.get(projectId ?? '')} · ${cwd}`}</small>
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
  const p = projectMessages[useContext(Language)]
  const register = useRegisterProject()
  const { sessionId } = useParams({ from: '/s/$sessionId', shouldThrow: false }) ?? {}
  const { data: list, isLoading, error, refetch } = useSessions(sessionId)
  const data = list?.sessions ?? []
  const active = data.find((session) => session.id === sessionId)
  const activeGroup = active?.projectId ? `project:${active.projectId}` : active?.bot
  const [expanded, setExpanded] = useState(new Map<string, boolean>())
  const [preferredWidth, setPreferredWidth] = useState<number | null>(() =>
    parseSidebarWidth(localStorage.getItem(SIDEBAR_WIDTH_KEY)),
  )
  const [viewport, setViewport] = useState(() => window.innerWidth)
  const bounds = sidebarWidthBounds(viewport)
  const sidebarWidth = preferredWidth === null ? bounds.default : clampSidebarWidth(preferredWidth, viewport)

  useEffect(() => {
    const update = () => setViewport(window.innerWidth)
    window.addEventListener('resize', update)
    return () => window.removeEventListener('resize', update)
  }, [])

  function resizeSidebar(width: number) {
    const next = clampSidebarWidth(width, viewport)
    setPreferredWidth(next)
    localStorage.setItem(SIDEBAR_WIDTH_KEY, String(next))
  }

  function resetSidebarWidth() {
    setPreferredWidth(null)
    localStorage.removeItem(SIDEBAR_WIDTH_KEY)
  }

  const collections = Map.groupBy(data, ({ bot }) => bot)
  const projects = list?.projects ?? []
  const threads = Map.groupBy(collections.get(undefined) ?? [], ({ projectId }) => projectId)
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
  const [modal, setModal] = useState<'search' | 'shortcuts' | 'newProject' | Selection>()
  const heading = typeof modal === 'object' ? (modal.thread ? p.thread : p.project) : modal && t[modal]
  const dialog = useRef<HTMLDialogElement>(null)

  useLayoutEffect(() => {
    if (sessionId && activeGroup) setExpanded((current) => new Map(current).set(activeGroup, true))
  }, [sessionId, activeGroup])

  function isExpanded(group: string) {
    return expanded.get(group) ?? group.startsWith('project:')
  }

  function toggle(group: string) {
    setExpanded(new Map(expanded).set(group, !isExpanded(group)))
  }

  function select(id: string) {
    dialog.current?.close()
    // Selecting the current result doesn't change the route or remount the active link.
    if (id !== sessionId) return
    if (activeGroup && !isExpanded(activeGroup)) toggle(activeGroup)
    else reveal(document.querySelector('.sidebar nav a[aria-current="page"]'))
  }

  function startProject(project: Project) {
    dialog.current?.close()
    notifyProjectSelected(project)
    void navigate({ to: '/' })
  }

  useDesktopCommand('open-folder', async () => {
    try {
      const path = await window.agentShell?.pickFolder()
      if (path) startProject(await register(path))
    } catch (cause) {
      setToast(errorMessage(cause))
    }
  })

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

  function sessionRow(session: SessionSummary, project?: Project) {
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
        {project && (
          <button
            type="button"
            disabled={session.busy}
            aria-label={`${p.thread} · ${title}`}
            title={p.thread}
            aria-haspopup="dialog"
            onClick={() => setModal({ project, thread: session })}
          >
            <Icon name="more" />
          </button>
        )}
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
        <aside
          className="sidebar"
          id="sidebar"
          style={preferredWidth === null ? undefined : { flexBasis: `${sidebarWidth}px` }}
        >
          <Link to="/" className="brand">
            <span className="brand-icon">
              <Icon name="mark" size={19} />
            </span>
            AgentShell
          </Link>
          <Link to="/" className="new-session" onClick={() => notifyProjectSelected()}>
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
            {list && !data.length && !projects.length && <p>{t.noSessions}</p>}
            {collections.size > 0 && <h2>{t.botCollections}</h2>}
            {Array.from(collections, ([bot, sessions]) => {
              if (!bot) return null
              const isOpen = isExpanded(bot)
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
                  {isOpen && sessions.map((s) => sessionRow(s))}
                </div>
              )
            })}
            {projects.length > 0 && <h2>{t.projects}</h2>}
            {projects.map((project) => {
              const { id, name, cwd } = project
              const group = `project:${id}`
              const sessions = threads.get(id) ?? []
              const isOpen = isExpanded(group)
              const busy = !isOpen && sessions.some((s) => s.busy)
              return (
                <div className="project" key={id}>
                  <div className="project-heading">
                    <button
                      type="button"
                      title={cwd}
                      aria-label={p.count(name, sessions.length)}
                      aria-expanded={isOpen}
                      aria-description={busy ? t.working : cwd}
                      onClick={() => toggle(group)}
                    >
                      <Icon name="folder" />
                      <span>{name}</span>
                      {busy && <span className="dot" title={t.working} />}
                      <small>{sessions.length}</small>
                      <Icon name="down" size={14} />
                    </button>
                    <button
                      type="button"
                      title={t.newSession}
                      aria-label={`${t.newSession} · ${cwd}`}
                      onClick={() => startProject(project)}
                    >
                      <Icon name="plus" />
                    </button>
                    <button
                      type="button"
                      title={p.project}
                      aria-label={`${p.project} · ${name}`}
                      aria-haspopup="dialog"
                      onClick={() => setModal({ project })}
                    >
                      <Icon name="more" />
                    </button>
                  </div>
                  {isOpen && sessions.map((s) => sessionRow(s, project))}
                </div>
              )
            })}
          </nav>
          <div className="sidebar-footer">
            <Link to="/settings" className="settings-link">
              <Icon name="settings" size={18} />
              {t.settings}
            </Link>
            <button type="button" title={t.shortcuts} aria-label={t.shortcuts} onClick={() => setModal('shortcuts')}>
              <Icon name="keyboard" size={18} />
            </button>
            <UpdateButton />
          </div>
          <SidebarResizer
            width={sidebarWidth}
            min={bounds.min}
            max={bounds.max}
            fallback={bounds.default}
            label={t.resizeSidebar}
            onResize={resizeSidebar}
            onReset={resetSidebarWidth}
          />
        </aside>
      )}
      <dialog ref={dialog} className="sidebar-dialog" aria-label={heading} onClose={() => setModal(undefined)}>
        <header>
          <h2>{heading}</h2>
          <button type="button" aria-label={t.closeDialog} onClick={() => dialog.current?.close()}>
            <Icon name="close" />
          </button>
        </header>
        {modal === 'search' && <SessionSearch sessions={data} projects={projects} select={select} />}
        {modal === 'newProject' && (
          <div className="picker-menu">
            <ProjectOptions projects={projects} select={startProject} allowName />
          </div>
        )}
        {typeof modal === 'object' && (
          <ProjectManager {...modal} hasThreads={threads.has(modal.project.id)} close={() => dialog.current?.close()} />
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
