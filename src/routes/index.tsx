import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { useEffect, useRef, useState } from 'react'
import { Composer } from '../components/chat/Composer'
import { DeepSeekSetupCard, DeepSeekSetupDialog } from '../components/layout/DeepSeekSetup'
import { Icon } from '../components/layout/Icon'
import { Header, Toasts } from '../components/layout/Status'
import { Terminal } from '../components/layout/Terminal'
import { errorMessage } from '../lib/api'
import { folder } from '../lib/format'
import { useMessages } from '../lib/i18n'
import { type Notice, noticeText } from '../lib/messages'
import {
  createSession,
  type Draft,
  useDraft,
  useSessions,
  useSettings,
  useWorkspace,
  type Workspace,
} from '../lib/session'
import { botNameSchema, DEFAULT_BOT } from '../shared/protocol'

interface PickerProps {
  target: Workspace
  select(target: Workspace): void
  bots: string[]
  projects: string[]
}

function WorkspacePicker({ target: { cwd, bot }, select, bots, projects }: PickerProps) {
  const t = useMessages()
  const picker = useRef<HTMLDetailsElement>(null)
  const [failure, setFailure] = useState<'invalidBot' | 'pickerError'>()
  function close() {
    setFailure(undefined)
    if (picker.current) picker.current.open = false
    picker.current?.querySelector('summary')?.focus()
  }
  function choose(next: Workspace) {
    select(next)
    close()
  }
  async function browse() {
    try {
      const path = await window.agentShell?.pickFolder()
      if (path) choose({ cwd: path })
    } catch {
      setFailure('pickerError')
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
        if (event.key === 'Escape') close()
      }}
    >
      <summary aria-label={t.chooseWorkspace} aria-description={cwd ?? bot} title={cwd ?? t.botsHint}>
        <Icon name={cwd ? 'folder' : 'bot'} />
        <span>{cwd ? folder(cwd) : `Bots · ${bot}`}</span>
        <Icon name="down" size={14} />
      </summary>
      <div className="picker-menu">
        <small>Bots</small>
        <form
          onSubmit={(event) => {
            event.preventDefault()
            const name = botNameSchema.safeParse(new FormData(event.currentTarget).get('bot'))
            if (!name.success) return setFailure('invalidBot')
            event.currentTarget.reset()
            choose({ bot: name.data })
          }}
        >
          <input
            name="bot"
            aria-label={t.botName}
            aria-invalid={failure === 'invalidBot'}
            placeholder={t.botName}
            autoComplete="off"
          />
          <button type="submit">{t.useBot}</button>
        </form>
        {failure === 'invalidBot' && <p role="alert">{t.invalidBot}</p>}
        {bots.map((name) => (
          <button type="button" key={name} onClick={() => choose({ bot: name })} aria-pressed={bot === name}>
            <Icon name="bot" />
            <span>{name}</span>
            {bot === name && <Icon name="check" />}
          </button>
        ))}
        <small>{t.projects}</small>
        <form
          onSubmit={(event) => {
            event.preventDefault()
            const path = new FormData(event.currentTarget).get('path')
            if (typeof path === 'string' && path.trim()) choose({ cwd: path.trim() })
          }}
        >
          <input
            key={cwd}
            name="path"
            aria-label={t.projectPath}
            placeholder={window.agentShell?.platform === 'win32' ? 'C:\\path\\to\\project' : '/path/to/project'}
            defaultValue={cwd}
            required
          />
          <button type="submit">{t.usePath}</button>
        </form>
        {window.agentShell && (
          <button type="button" onClick={browse}>
            <Icon name="folder" /> {t.browse}
          </button>
        )}
        {failure === 'pickerError' && <p role="alert">{t.pickerError}</p>}
        {projects.map((path) => (
          <button
            type="button"
            key={path}
            onClick={() => choose({ cwd: path })}
            title={path}
            aria-pressed={path === cwd}
          >
            <Icon name="folder" />
            <span>{path}</span>
            {path === cwd && <Icon name="check" />}
          </button>
        ))}
      </div>
    </details>
  )
}

function Index() {
  const t = useMessages()
  const prompts = [
    { icon: 'code', title: t.explore, text: t.explorePrompt },
    { icon: 'branch', title: t.review, text: t.reviewPrompt },
    { icon: 'bug', title: t.fix, text: t.fixPrompt },
  ] satisfies { icon: 'code' | 'branch' | 'bug'; title: string; text: string }[]
  const navigate = useNavigate()
  const { target, select } = useWorkspace()
  const [lastFolder, setLastFolder] = useState('')
  const { draft, setDraft } = useDraft('new')
  const [sending, setSending] = useState(false)
  const [toast, setToast] = useState<Notice>('')
  const [setupOpen, setSetupOpen] = useState(false)
  const [dismissed, setDismissed] = useState(false)
  const { data, error, isLoading, refetch } = useSessions()
  const { data: settings } = useSettings()
  const bots = new Set([DEFAULT_BOT, ...(data?.bots ?? [])])
  if (target.bot) bots.add(target.bot)
  const projects = new Set(data?.sessions.filter((session) => !session.bot).map((session) => session.cwd))
  if (lastFolder) projects.add(lastFolder)
  const deepseekSource = settings?.credentials?.deepseek
  const showSetup = settings?.defaultModel.provider === 'deepseek' && !deepseekSource && !dismissed

  useEffect(() => {
    const desktop = window.agentShell
    if (!desktop) return
    let cancelled = false
    if (target.cwd) desktop.rememberFolder(target.cwd)
    void desktop
      .lastFolder()
      .then((path) => {
        if (!cancelled) setLastFolder(path ?? '')
      })
      .catch(() => console.warn('Could not restore the last folder.'))
    return () => {
      cancelled = true
    }
  }, [target.cwd])

  async function start(message: Draft) {
    setSending(true)
    try {
      const sessionId = await createSession(target, message)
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
      <Header title={t.newSession} connection={error ? 'closed' : isLoading ? 'connecting' : 'live'} />
      <div className="welcome">
        <section className="column">
          <div className="art">
            <Terminal />
          </div>
          <h1>{t.welcome}</h1>
          {showSetup && <DeepSeekSetupCard onOpen={() => setSetupOpen(true)} onDismiss={() => setDismissed(true)} />}
          <Composer draft={draft} onChange={setDraft} onSend={start} disabled={!!error} sending={sending}>
            <WorkspacePicker target={target} select={select} bots={[...bots]} projects={[...projects]} />
          </Composer>
          {error ? (
            <p className="notice" role="alert">
              {noticeText(t, errorMessage(error))}{' '}
              <button type="button" onClick={() => refetch()}>
                {t.retry}
              </button>
            </p>
          ) : target.bot ? (
            <small className="prompts muted">{t.botsHint}</small>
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
