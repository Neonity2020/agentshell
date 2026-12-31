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
  const p = personaMessages[useContext(Language)]
  const dialog = useRef<HTMLDialogElement>(null)
  const editor = usePersona(bot, (message) => {
    notify(message)
    dialog.current?.close()
  })
  useEffect(() => {
    dialog.current?.showModal()
  }, [])
  return (
    <dialog
      className="model-dialog persona-dialog"
      aria-label={p.title}
      ref={dialog}
      onClose={close}
      onCancel={(event) => {
        if (editor.saving) event.preventDefault()
      }}
    >
      <header className="setup-header">
        <h2>{p.title}</h2>
        <span title={bot}>
          <Icon name="bot" />
          {bot}
        </span>
      </header>
      <PersonaForm editor={editor} cancel={() => dialog.current?.close()} />
    </dialog>
  )
}

export function usePersona(bot: string, notify: Props['notify']) {
  const p = personaMessages[useContext(Language)]
  const cache = useQueryClient()
  const path = `/api/settings?bot=${encodeURIComponent(bot)}`
  const queryKey = ['persona', bot]
  const { data, error, refetch } = useQuery({
    queryKey,
    queryFn: ({ signal }) => apiFetch(path, botPersonaSchema, { signal }),
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  })
  const [draft, setDraft] = useState<BotPersona>()
  const [failure, setFailure] = useState<Notice>('')
  const [saving, setSaving] = useState(false)
  const fields = draft ?? data
  const dirty =
    !!draft && (draft.role !== data?.role || draft.style !== data?.style || draft.instructions !== data?.instructions)

  function edit(value?: BotPersona) {
    setDraft(value)
    setFailure('')
  }

  async function save() {
    if (!dirty || saving || error) return
    setSaving(true)
    try {
      const saved = await apiFetch(path, botPersonaSchema, { method: 'PUT', body: JSON.stringify(draft) })
      cache.setQueryData(queryKey, saved)
      edit()
      void cache.invalidateQueries({ queryKey: ['sessions'] })
      notify(Object.values(saved).some(Boolean) ? p.saved : p.cleared)
    } catch (cause) {
      setFailure(errorMessage(cause))
    } finally {
      setSaving(false)
    }
  }
  return { fields, dirty, edit, saving, save, failure, error, refetch }
}

export function PersonaForm({ editor, cancel }: { editor: ReturnType<typeof usePersona>; cancel?(): void }) {
  const t = useMessages()
  const p = personaMessages[useContext(Language)]
  const { fields, dirty, edit, saving, save, failure, error, refetch } = editor
  const role = useRef<HTMLInputElement>(null)
  const focusRole = !!cancel && !!fields
  const hasText = fields && Object.values(fields).some((text) => text.trim())
  useEffect(() => {
    if (focusRole) role.current?.focus()
  }, [focusRole])

  return (
    <form
      className="persona-form"
      onSubmit={(event) => {
        event.preventDefault()
        void save()
      }}
    >
      <p>{p.scope}</p>
      {error && (
        <p role="alert" className="danger">
          {noticeText(t, errorMessage(error))}
        </p>
      )}
      {!fields && !error && <p role="status">{t.loading}</p>}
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
              onChange={(event) => edit({ ...fields, role: event.target.value })}
            />
          </label>
          <label>
            {p.style}
            <input
              value={fields.style}
              placeholder={p.example.style}
              maxLength={botPersonaSchema.shape.style.maxLength ?? undefined}
              disabled={saving}
              onChange={(event) => edit({ ...fields, style: event.target.value })}
            />
          </label>
          <label>
            {p.instructions}
            <textarea
              rows={cancel ? 5 : 7}
              value={fields.instructions}
              placeholder={p.example.instructions}
              maxLength={botPersonaSchema.shape.instructions.maxLength ?? undefined}
              disabled={saving}
              onChange={(event) => edit({ ...fields, instructions: event.target.value })}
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
          <button type="button" disabled={saving} onClick={() => edit(hasText ? emptyPersona : p.example)}>
            {hasText ? p.clear : p.fill}
          </button>
        )}
        {(cancel || dirty) && (
          <button type="button" disabled={saving} onClick={cancel ?? (() => edit())}>
            {cancel ? t.cancel : p.discard}
          </button>
        )}
        {error ? (
          <button className="save" type="button" onClick={() => void refetch()}>
            {t.retry}
          </button>
        ) : (
          <button className="save" type="submit" disabled={!dirty || saving}>
            {saving ? t.saving : p.save}
          </button>
        )}
      </div>
    </form>
  )
}
