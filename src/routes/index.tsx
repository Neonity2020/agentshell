import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { useRef, useState } from 'react'
import { Composer } from '../components/chat/Composer'
import { PersonaButton } from '../components/layout/BotPersona'
import { DeepSeekSetupCard, DeepSeekSetupDialog } from '../components/layout/DeepSeekSetup'
import { Icon } from '../components/layout/Icon'
import { ProjectOptions } from '../components/layout/ProjectOptions'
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
  const [invalid, setInvalid] = useState(false)
  function close() {
    setInvalid(false)
    if (picker.current) picker.current.open = false
    picker.current?.querySelector('summary')?.focus()
  }
  function choose(next: Workspace) {
    select(next)
    close()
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
            if (!name.success) return setInvalid(true)
            event.currentTarget.reset()
            choose({ bot: name.data })
          }}
        >
          <input name="bot" aria-label={t.botName} aria-invalid={invalid} placeholder={t.botName} autoComplete="off" />
          <button type="submit">{t.useBot}</button>
        </form>
        {invalid && <p role="alert">{t.invalidBot}</p>}
        {bots.map((name) => (
          <button type="button" key={name} onClick={() => choose({ bot: name })} aria-pressed={bot === name}>
            <Icon name="bot" />
            <span>{name}</span>
            {bot === name && <Icon name="check" />}
          </button>
        ))}
        <small>{t.projects}</small>
        <ProjectOptions cwd={cwd} projects={projects} select={(cwd) => choose({ cwd })} />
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
  const { target, select, activeBot } = useWorkspace()
  const { draft, setDraft } = useDraft('new')
  const [sending, setSending] = useState(false)
  const [toast, setToast] = useState<Notice>('')
  const [setupOpen, setSetupOpen] = useState(false)
  const [dismissed, setDismissed] = useState(false)
  const { data, error, isLoading, refetch } = useSessions()
  const { data: settings } = useSettings()
  const bots = new Set([DEFAULT_BOT, ...(data?.bots ?? []), activeBot])
  const projects = data?.sessions.filter((session) => !session.bot).map((session) => session.cwd) ?? []
  const deepseekSource = settings?.credentials?.deepseek
  const showSetup = settings?.defaultModel.provider === 'deepseek' && !deepseekSource && !dismissed

  async function start(message: Draft) {
    setSending(true)
    try {
      const sessionId = await createSession(target, message)
      void refetch()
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
            <WorkspacePicker target={target} select={select} bots={[...bots]} projects={projects} />
            {target.bot && <PersonaButton bot={target.bot} notify={setToast} />}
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
