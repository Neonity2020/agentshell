import { useQueryClient } from '@tanstack/react-query'
import { useContext, useEffect, useRef, useState } from 'react'
import { apiFetch, errorMessage, post } from '../../lib/api'
import { Language, useMessages } from '../../lib/i18n'
import { type Notice, noticeText } from '../../lib/messages'
import { providerMessages } from '../../lib/provider-messages'
import {
  builtinProviders,
  customBaseUrlSchema,
  magpieProvider,
  modelRefSchema,
  providerPaths,
  providerProtocol,
  type Settings,
  setCredentialSchema,
  settingsSchema,
  updateSettingsSchema,
} from '../../shared/protocol'

const protocols = {
  openai: 'OpenAI Chat Completions',
  'openai-responses': 'OpenAI Responses',
  anthropic: 'Anthropic Messages',
}

export function ProviderSetup({
  settings,
  onSaved,
  removeKey,
  disabled,
}: {
  settings: Settings
  onSaved(): void
  removeKey(name: string): void
  disabled: boolean
}) {
  const t = useMessages()
  const labels = providerMessages[useContext(Language)]
  const [editing, setEditing] = useState<string>()
  return (
    <div className="settings-form column">
      <fieldset disabled={disabled}>
        <legend>{labels.title}</legend>
        <div className="provider-intro">
          <p>{labels.help}</p>
          <button type="button" className="save" onClick={() => setEditing('')}>
            {labels.add}
          </button>
        </div>
        {Object.entries(settings.providers).map(([name, config]) => {
          if (builtinProviders.includes(name) || name === magpieProvider) return null
          const source = settings.credentials?.[name]
          return (
            <section key={name} aria-label={name} className="credential-status" data-source={source ?? 'missing'}>
              <div>
                <strong>{config.modelId ? `${name}/${config.modelId}` : name}</strong>
                {config.compatible && <div>{protocols[config.compatible]}</div>}
                <span className="credential-source">
                  {source === 'env' ? t.keyEnv : source === 'file' ? t.keyFile : t.noKey}
                </span>
              </div>
              <div className="setup-card-actions">
                <button type="button" onClick={() => setEditing(name)}>
                  {labels.edit}
                </button>
                {source === 'file' && (
                  <button type="button" onClick={() => removeKey(name)}>
                    {t.removeKey}
                  </button>
                )}
              </div>
            </section>
          )
        })}
      </fieldset>
      {editing !== undefined && (
        <ProviderDialog name={editing} settings={settings} onClose={() => setEditing(undefined)} onSaved={onSaved} />
      )}
    </div>
  )
}

function ProviderDialog({
  name,
  settings,
  onClose,
  onSaved,
}: {
  name: string
  settings: Settings
  onClose(): void
  onSaved(): void
}) {
  const t = useMessages()
  const labels = providerMessages[useContext(Language)]
  const cache = useQueryClient()
  const dialog = useRef<HTMLDialogElement>(null)
  const [savedName, setSavedName] = useState(name)
  const config = settings.providers[savedName]
  const source = settings.credentials?.[savedName]
  const [compatible, setCompatible] = useState(config?.compatible ?? 'openai')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<keyof typeof labels.errors | { notice: Notice }>()
  const title = name ? labels.edit : labels.add
  const defaultId = settings.defaultModel.provider === savedName ? settings.defaultModel.id : undefined
  const modelId = config?.modelId ?? defaultId ?? ''
  useEffect(() => {
    dialog.current?.showModal()
  }, [])

  async function submit(form: HTMLFormElement) {
    const data = new FormData(form)
    const field = (key: string) => String(data.get(key) ?? '').trim()
    const provider = field('provider')
    const id = field('modelId')
    const baseURL = field('baseURL')
    const apiKeyEnv = field('apiKeyEnv') || undefined
    const apiKey = field('apiKey')
    if (
      !modelRefSchema.shape.provider.safeParse(provider).success ||
      builtinProviders.includes(provider) ||
      provider === magpieProvider ||
      (!savedName && (settings.providers[provider] || settings.credentials?.[provider]))
    )
      return setError('invalidName')
    if (!id) return setError('invalidModel')
    if (!customBaseUrlSchema.safeParse(baseURL).success) return setError('invalidUrl')
    if (source === 'file' && config?.baseURL && new URL(config.baseURL).origin !== new URL(baseURL).origin)
      return setError('changedHost')
    const result = updateSettingsSchema.safeParse({
      providers: { [provider]: { compatible, baseURL, modelId: id, apiKeyEnv } },
      ...(data.has('makeDefault') ? { defaultModel: { provider, id } } : {}),
    })
    const credential = setCredentialSchema.safeParse({ provider, apiKey, baseURL })
    if (!result.success || (apiKey ? !credential.success : !apiKeyEnv && !source)) return setError('invalidKey')

    setError(undefined)
    setSaving(true)
    try {
      const saved = await apiFetch('/api/settings', settingsSchema, {
        method: 'PUT',
        body: JSON.stringify(result.data),
      })
      cache.setQueryData(['settings'], saved)
      setSavedName(provider)
      if (credential.success) {
        try {
          const updated = await post('/api/settings/credentials', settingsSchema, credential.data)
          cache.setQueryData(['settings'], updated)
        } catch {
          return setError('keyFailed')
        }
      }
      onSaved()
      dialog.current?.close()
    } catch (cause) {
      setError({ notice: errorMessage(cause) })
    } finally {
      setSaving(false)
    }
  }

  return (
    <dialog
      ref={dialog}
      className="setup-dialog settings-form provider-dialog"
      aria-label={title}
      onClose={onClose}
      onCancel={(event) => {
        if (saving) event.preventDefault()
      }}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault()
          void submit(event.currentTarget)
        }}
      >
        <fieldset disabled={saving}>
          <legend>{title}</legend>
          <div className="field-pair">
            <label>
              {labels.name}
              <input
                name="provider"
                required
                defaultValue={name}
                readOnly={!!savedName}
                placeholder="gateway"
                autoComplete="off"
                spellCheck={false}
              />
            </label>
            <label>
              {labels.protocol}
              <select
                value={compatible}
                onChange={(event) => setCompatible(providerProtocol.parse(event.target.value))}
              >
                {providerProtocol.options.map((value) => (
                  <option key={value} value={value}>
                    {protocols[value]}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <label>
            {t.baseUrl}
            <input
              type="url"
              name="baseURL"
              required
              defaultValue={config?.baseURL ?? ''}
              placeholder="https://example.org/v1"
              autoComplete="off"
              spellCheck={false}
            />
          </label>
          <p>{labels.baseHelp(providerPaths[compatible])}</p>
          <label>
            {labels.model}
            <input
              name="modelId"
              required
              defaultValue={modelId}
              placeholder="team/chat"
              autoComplete="off"
              spellCheck={false}
            />
          </label>
          <div className="field-pair">
            <label>
              {labels.key}
              <input
                type="password"
                name="apiKey"
                autoComplete="off"
                maxLength={512}
                placeholder={source === 'file' ? labels.keepKey : undefined}
              />
            </label>
            <label>
              {t.envName}
              <input
                name="apiKeyEnv"
                autoComplete="off"
                spellCheck={false}
                defaultValue={config?.apiKeyEnv}
                placeholder="GATEWAY_API_KEY"
              />
            </label>
          </div>
          <p>{labels.keyHelp}</p>
          <label className="compatible">
            <input type="checkbox" name="makeDefault" defaultChecked={modelId === defaultId} />
            {labels.useDefault}
          </label>
          {error && (
            <p role="alert" className="danger">
              {typeof error === 'string' ? labels.errors[error] : noticeText(t, error.notice)}
            </p>
          )}
        </fieldset>
        <div className="form-actions">
          <button type="button" disabled={saving} onClick={() => dialog.current?.close()}>
            {t.cancel}
          </button>
          <button className="save" type="submit" disabled={saving}>
            {saving ? t.saving : labels.save}
          </button>
        </div>
      </form>
    </dialog>
  )
}
