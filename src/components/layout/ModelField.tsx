import { useRef, useState } from 'react'
import { errorMessage, post } from '../../lib/api'
import { modelName } from '../../lib/format'
import { useMessages } from '../../lib/i18n'
import { type Notice, noticeText } from '../../lib/messages'
import { useSettings } from '../../lib/session'
import { type ModelRef, modelRefSchema, stateResponseSchema } from '../../shared/protocol'
import { Icon } from './Icon'
import './settings.css'

export function parseModel(value: FormDataEntryValue | null) {
  if (typeof value !== 'string') return
  const slash = value.indexOf('/')
  if (slash < 1) return
  return modelRefSchema.safeParse({ provider: value.slice(0, slash), id: value.slice(slash + 1) }).data
}

export function ModelField({
  name,
  label,
  model,
  models,
  optional = false,
  onChange,
}: {
  name: string
  label: string
  model?: ModelRef
  models: ModelRef[]
  optional?: boolean
  onChange?: (text: string) => void
}) {
  const t = useMessages()
  return (
    <label>
      {label}
      <input
        name={name}
        list={`${name}-models`}
        defaultValue={model && modelName(model)}
        required={!optional}
        placeholder={optional ? t.useSessionModel : 'provider/model'}
        autoComplete="off"
        spellCheck={false}
        onChange={(event) => onChange?.(event.target.value)}
      />
      <datalist id={`${name}-models`}>
        {models.map((m) => (
          <option key={modelName(m)} value={modelName(m)} />
        ))}
      </datalist>
    </label>
  )
}

export function SessionModel({ model, path, disabled }: { model: ModelRef; path: string; disabled: boolean }) {
  const t = useMessages()
  const dialog = useRef<HTMLDialogElement>(null)
  const { data } = useSettings()
  const [error, setError] = useState<Notice>('')
  const [saving, setSaving] = useState(false)
  async function submit(form: HTMLFormElement) {
    const ref = parseModel(new FormData(form).get('sessionModel'))
    if (!ref) return setError({ key: 'invalidModel' })
    setSaving(true)
    try {
      await post(`${path}/model`, stateResponseSchema, { model: ref })
      dialog.current?.close()
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      setSaving(false)
    }
  }
  return (
    <>
      <button
        className="model-button"
        type="button"
        aria-label={t.switchModel}
        title={modelName(model)}
        disabled={disabled}
        onClick={() => {
          setError('')
          dialog.current?.showModal()
        }}
      >
        <span>{model.id}</span>
        <Icon name="down" size={13} />
      </button>
      <dialog
        ref={dialog}
        className="model-dialog"
        aria-label={t.switchModel}
        onClose={(e) => e.currentTarget.querySelector('form')?.reset()}
      >
        <form
          onSubmit={(event) => {
            event.preventDefault()
            void submit(event.currentTarget)
          }}
        >
          <h2>{t.switchModel}</h2>
          <p className="muted">{t.switchHelp}</p>
          <ModelField name="sessionModel" label={t.sessionModel} model={model} models={data?.models ?? []} />
          {error && (
            <p role="alert" className="danger">
              {noticeText(t, error)}
            </p>
          )}
          <div className="form-actions">
            <button type="button" onClick={() => dialog.current?.close()}>
              {t.cancel}
            </button>
            <button className="save" disabled={saving || disabled} type="submit">
              {t.switchAction}
            </button>
          </div>
        </form>
      </dialog>
    </>
  )
}
