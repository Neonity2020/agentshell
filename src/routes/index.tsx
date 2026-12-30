import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { useEffect, useRef, useState } from 'react'
import { Composer } from '../components/chat/Composer'
import { DeepSeekSetupCard, DeepSeekSetupDialog } from '../components/layout/DeepSeekSetup'
import { Icon } from '../components/layout/Icon'
import { Header, Toasts } from '../components/layout/Status'
import { Terminal } from '../components/layout/Terminal'
import { errorMessage } from '../lib/api'
import { folder } from '../lib/format'
import { createSession, type Draft, subscribeFolderSelected, useDraft, useSessions, useSettings } from '../lib/session'

function ProjectPicker({ cwd, select, projects }: { cwd: string; select(path: string): void; projects: string[] }) {
  const picker = useRef<HTMLDetailsElement>(null)
  const [failure, setFailure] = useState(false)
  function choose(path: string) {
    const trimmed = path.trim()
    setFailure(false)
    select(trimmed)
    window.agentShell?.rememberFolder(trimmed)
    if (picker.current) picker.current.open = false
    picker.current?.querySelector('summary')?.focus()
  }
  async function browse() {
    try {
      const path = await window.agentShell?.pickFolder()
      if (path) choose(path)
    } catch {
      setFailure(true)
    }
  }
  return (
    <details
      className="picker"
      ref={picker}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') choose(cwd)
      }}
    >
      <summary aria-label="Choose project" title={cwd || 'Use the server working directory'}>
        <Icon name="folder" />
        <span>{cwd ? folder(cwd) : 'Server directory'}</span>
        <Icon name="down" size={14} />
      </summary>
      <div className="picker-menu">
        <form
          onSubmit={(event) => {
            event.preventDefault()
            const path = new FormData(event.currentTarget).get('path')
            if (typeof path === 'string') choose(path)
          }}
        >
          <input key={cwd} name="path" aria-label="Project path" placeholder="/path/to/project" defaultValue={cwd} />
          <button type="submit">Use path</button>
        </form>
        {window.agentShell && (
          <button type="button" onClick={browse}>
            <Icon name="folder" /> Browse folders…
          </button>
        )}
        {failure && <p role="alert">Could not open the folder picker. Enter a path above.</p>}
        {['', ...projects].map((path) => (
          <button type="button" key={path} onClick={() => choose(path)} title={path}>
            <Icon name="folder" />
            <span>{path || 'Server directory'}</span>
            {path === cwd && <Icon name="check" />}
          </button>
        ))}
      </div>
    </details>
  )
}

const prompts = [
  {
    icon: 'code',
    title: 'Explore codebase',
    text: 'Explain how this project is organized and where to start reading.',
  },
  { icon: 'branch', title: 'Review changes', text: 'Review the current changes and flag any bugs or missing tests.' },
  { icon: 'bug', title: 'Fix a bug', text: 'Help me track down and fix this bug: ' },
] satisfies { icon: 'code' | 'branch' | 'bug'; title: string; text: string }[]

function Index() {
  const navigate = useNavigate()
  const [cwd, setCwd] = useState('')
  const chosen = useRef(false)
  const { draft, setDraft } = useDraft('new')
  const [sending, setSending] = useState(false)
  const [toast, setToast] = useState('')
  const [setupOpen, setSetupOpen] = useState(false)
  const [dismissed, setDismissed] = useState(false)
  const { data, error, isLoading, refetch } = useSessions()
  const { data: settings } = useSettings()
  const projects = Array.from(new Set(data?.map((session) => session.cwd)))
  const deepseekSource = settings?.credentials?.deepseek
  const showSetup = settings?.defaultModel.provider === 'deepseek' && !deepseekSource && !dismissed

  useEffect(() => {
    const unsubscribe = subscribeFolderSelected((path) => {
      chosen.current = true
      setCwd(path)
    })
    let cancelled = false
    void window.agentShell
      ?.lastFolder()
      .then((path) => {
        if (!cancelled && !chosen.current && path) setCwd(path)
      })
      .catch(() => console.warn('Could not restore the last folder.'))
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [])

  function selectCwd(path: string) {
    chosen.current = true
    setCwd(path)
  }

  async function start(message: Draft) {
    setSending(true)
    try {
      const sessionId = await createSession(cwd, message)
      await navigate({ to: '/s/$sessionId', params: { sessionId } })
      window.agentShell?.saveDraft('new', '', message.text)
    } catch (error) {
      setToast(errorMessage(error))
    } finally {
      setSending(false)
    }
  }

  return (
    <>
      <Header title="New session" connection={error ? 'closed' : isLoading ? 'connecting' : 'live'} />
      <div className="welcome">
        <section className="column">
          <div className="art">
            <Terminal />
          </div>
          <h1>What are we building?</h1>
          {showSetup && <DeepSeekSetupCard onOpen={() => setSetupOpen(true)} onDismiss={() => setDismissed(true)} />}
          <Composer draft={draft} onChange={setDraft} onSend={start} disabled={!!error} sending={sending}>
            <ProjectPicker cwd={cwd} select={selectCwd} projects={projects} />
          </Composer>
          {error ? (
            <p className="notice" role="alert">
              {errorMessage(error)}{' '}
              <button type="button" onClick={() => refetch()}>
                Retry
              </button>
            </p>
          ) : (
            <div className="prompts">
              {prompts.map((prompt) => (
                <button
                  type="button"
                  key={prompt.icon}
                  disabled={sending}
                  onClick={() => {
                    setDraft({ ...draft, text: draft.text ? `${draft.text}\n${prompt.text}` : prompt.text })
                    document.querySelector('textarea')?.focus()
                  }}
                >
                  <Icon name={prompt.icon} />
                  {prompt.title}
                </button>
              ))}
            </div>
          )}
        </section>
      </div>
      <DeepSeekSetupDialog
        open={setupOpen}
        source={deepseekSource}
        onClose={() => {
          setSetupOpen(false)
          requestAnimationFrame(() => document.querySelector('textarea')?.focus())
        }}
      />
      <Toasts message={toast} dismiss={setToast} />
    </>
  )
}

export const Route = createFileRoute('/')({ component: Index })
