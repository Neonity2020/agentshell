import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useContext, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { apiFetch, errorMessage } from '../../lib/api'
import { Language, useMessages } from '../../lib/i18n'
import { type Notice, noticeText } from '../../lib/messages'
import { personaMessages } from '../../lib/persona-messages'
import { type BotPersona, botPersonaSchema, emptyPersona } from '../../shared/protocol'
import { Icon } from './Icon'
import './settings.css'

interface Props {
  bot: string
  notify(message: string): void
}

export function PersonaButton({ bot, notify }: Props) {
  const { title } = personaMessages[useContext(Language)]
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" className="persona-button" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <Icon name="persona" />
        {title}
      </button>
      {open &&
        createPortal(<PersonaDialog key={bot} bot={bot} notify={notify} close={() => setOpen(false)} />, document.body)}
    </>
  )
}

function PersonaDialog({ bot, notify, close }: Props & { close(): void }) {
  const t = useMessages()
  const p = personaMessages[useContext(Language)]
  const dialog = useRef<HTMLDialogElement>(null)
  const role = useRef<HTMLInputElement>(null)
  const cache = useQueryClient()
  const path = `/api/settings?bot=${encodeURIComponent(bot)}`
  const { data, error, refetch, isSuccess } = useQuery({
    queryKey: ['persona', bot],
    queryFn: ({ signal }) => apiFetch(path, botPersonaSchema, { signal }),
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  })
  const [draft, setDraft] = useState<BotPersona>()
  const [failure, setFailure] = useState<Notice>('')
  const [saving, setSaving] = useState(false)
  const fields = draft ?? data
  const hasText = fields && Object.values(fields).some((text) => text.trim())

  useEffect(() => {
    dialog.current?.showModal()
  }, [])
  useEffect(() => {
    if (isSuccess) role.current?.focus()
  }, [isSuccess])

  async function save() {
    if (!fields || saving) return
    setSaving(true)
    setFailure('')
    try {
      const saved = await apiFetch(path, botPersonaSchema, { method: 'PUT', body: JSON.stringify(fields) })
      void cache.invalidateQueries({ queryKey: ['sessions'] })
      notify(Object.values(saved).some(Boolean) ? p.saved : p.cleared)
      dialog.current?.close()
    } catch (cause) {
      setFailure(errorMessage(cause))
    } finally {
      setSaving(false)
    }
  }

  return (
    <dialog
      className="model-dialog persona-dialog"
      aria-label={p.title}
      ref={dialog}
      onClose={close}
      onCancel={(event) => {
        if (saving) event.preventDefault()
      }}
    >
      <header className="setup-header">
        <h2>{p.title}</h2>
        <span title={bot}>
          <Icon name="bot" />
          {bot}
        </span>
      </header>
      <p>{p.scope}</p>
      {error && (
        <p role="alert" className="danger">
          {noticeText(t, errorMessage(error))}
        </p>
      )}
      {!data && !error && <p role="status">{t.loading}</p>}
      <form
        onSubmit={(event) => {
          event.preventDefault()
          void save()
        }}
      >
        {fields && (
          <>
            <label>
              {p.role}
              <input
                ref={role}
                value={fields.role}
                placeholder={p.example.role}
                maxLength={botPersonaSchema.shape.role.maxLength ?? undefined}
                disabled={saving}
                onChange={(event) => setDraft({ ...fields, role: event.target.value })}
              />
            </label>
            <label>
              {p.style}
              <input
                value={fields.style}
                placeholder={p.example.style}
                maxLength={botPersonaSchema.shape.style.maxLength ?? undefined}
                disabled={saving}
                onChange={(event) => setDraft({ ...fields, style: event.target.value })}
              />
            </label>
            <label>
              {p.instructions}
              <textarea
                rows={5}
                value={fields.instructions}
                placeholder={p.example.instructions}
                maxLength={botPersonaSchema.shape.instructions.maxLength ?? undefined}
                disabled={saving}
                onChange={(event) => setDraft({ ...fields, instructions: event.target.value })}
              />
            </label>
          </>
        )}
        {failure && (
          <p role="alert" className="danger">
            {noticeText(t, failure)}
          </p>
        )}
        <div className="form-actions">
          {fields && (
            <button
              type="button"
              disabled={saving}
              onClick={() => {
                setDraft(hasText ? emptyPersona : p.example)
                setFailure('')
              }}
            >
              {hasText ? p.clear : p.fill}
            </button>
          )}
          <button type="button" disabled={saving} onClick={() => dialog.current?.close()}>
            {t.cancel}
          </button>
          {error ? (
            <button className="save" type="button" onClick={() => void refetch()}>
              {t.retry}
            </button>
          ) : (
            <button className="save" type="submit" disabled={!draft || saving}>
              {saving ? t.saving : p.save}
            </button>
          )}
        </div>
      </form>
    </dialog>
  )
}
