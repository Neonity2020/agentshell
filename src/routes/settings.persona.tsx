import { createFileRoute, useBlocker } from '@tanstack/react-router'
import { useContext, useState } from 'react'
import { PersonaForm, usePersona } from '../components/layout/BotPersona'
import { Icon } from '../components/layout/Icon'
import { Toasts } from '../components/layout/Status'
import { errorMessage } from '../lib/api'
import { Language, useMessages } from '../lib/i18n'
import { noticeText } from '../lib/messages'
import { personaMessages } from '../lib/persona-messages'
import { botChoices, useSessions } from '../lib/session'

function PersonaSettings() {
  const t = useMessages()
  const p = personaMessages[useContext(Language)]
  const { data, error, refetch } = useSessions()
  const { bots, activeBot } = botChoices(data?.bots)
  const [bot, setBot] = useState(activeBot)
  const [toast, setToast] = useState('')
  const editor = usePersona(bot, setToast)
  const canLeave = () => !editor.saving && (!editor.dirty || window.confirm(p.confirmDiscard(bot)))
  useBlocker({
    disabled: !editor.dirty,
    shouldBlockFn: ({ current, next }) => current.pathname !== next.pathname && !canLeave(),
  })

  return (
    <section className="settings-page" aria-label={p.page}>
      <div className="settings-form column persona-settings">
        <header>
          <Icon name="bot" size={22} />
          <label>
            {p.bot}
            <select
              value={bot}
              title={bot}
              disabled={editor.saving}
              onChange={(event) => {
                if (!canLeave()) return
                editor.edit()
                setToast('')
                setBot(event.target.value)
              }}
            >
              {bots.map((name) => (
                <option key={name}>{name}</option>
              ))}
            </select>
          </label>
          {editor.dirty && <small role="status">{p.unsaved}</small>}
        </header>
        {error && (
          <div role="alert" className="notice">
            {noticeText(t, errorMessage(error))}
            <button type="button" onClick={() => void refetch()}>
              {t.retry}
            </button>
          </div>
        )}
        <PersonaForm editor={editor} />
        <Toasts message={toast} dismiss={setToast} />
      </div>
    </section>
  )
}

export const Route = createFileRoute('/settings/persona')({ component: PersonaSettings })
