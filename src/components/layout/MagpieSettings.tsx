import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useContext, useRef, useState } from 'react'
import { apiFetch, errorMessage, post } from '../../lib/api'
import { Language, useMessages } from '../../lib/i18n'
import { magpieMessages } from '../../lib/magpie-messages'
import { noticeText } from '../../lib/messages'
import { useSettings } from '../../lib/session'
import {
  magpieProvider,
  magpieStatusSchema,
  providerProtocol,
  setCredentialSchema,
  settingsSchema,
  updateSettingsSchema,
} from '../../shared/protocol'
import './settings.css'

const magpiePath = '/api/settings/magpie'
const refreshPath = '/api/settings/magpie/refresh'
const queryKey = ['magpie'] as const

function savePayload(form: HTMLFormElement) {
  const data = new FormData(form)
  const baseURL = String(data.get('baseURL') ?? '').trim()
  const compatible = providerProtocol.safeParse(data.get('protocol')).data
  const apiKeyEnv = String(data.get('apiKeyEnv') ?? '').trim()
  const config = updateSettingsSchema.safeParse({
    providers: {
      [magpieProvider]: {
        baseURL: baseURL || null,
        ...(compatible ? { compatible } : {}),
        ...(apiKeyEnv ? { apiKeyEnv } : {}),
      },
    },
  })
  if (!config.success || !compatible) return undefined
  const apiKey = String(data.get('apiKey') ?? '').trim()
  const credentialInput = apiKey
    ? setCredentialSchema.safeParse({
        provider: magpieProvider,
        apiKey,
        ...(baseURL ? { baseURL } : {}),
      })
    : undefined
  if (apiKey && !credentialInput?.success) return undefined
  return {
    config: config.data,
    apiKey,
    credential: credentialInput?.success ? credentialInput.data : undefined,
  }
}

export function MagpieSettings() {
  const t = useMessages()
  const p = magpieMessages[useContext(Language)]
  const cache = useQueryClient()
  const { data: settings } = useSettings()
  const { data, error, refetch } = useQuery({
    queryKey,
    queryFn: ({ signal }) => apiFetch(magpiePath, magpieStatusSchema, { signal }),
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
  })
  const keyInput = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState<'save' | 'refresh' | 'remove'>()
  const [notice, setNotice] = useState<'saved' | 'keyRemoved'>()
  const [failure, setFailure] = useState<unknown>()
  const [invalid, setInvalid] = useState<'settings' | 'key'>()
  const [keyFailed, setKeyFailed] = useState(false)
  const [refreshFailed, setRefreshFailed] = useState(false)
  const config = settings?.providers.magpie
  const disabled = busy !== undefined

  async function submit(form: HTMLFormElement) {
    if (!settings) return
    setInvalid(undefined)
    setFailure(undefined)
    setNotice(undefined)
    setKeyFailed(false)
    setRefreshFailed(false)
    const data = new FormData(form)
    const apiKey = String(data.get('apiKey') ?? '').trim()
    const baseURL = String(data.get('baseURL') ?? '').trim()
    if (apiKey && !setCredentialSchema.safeParse({ provider: magpieProvider, apiKey }).success) {
      setInvalid('key')
      return
    }
    const payload = savePayload(form)
    if (!payload) {
      setInvalid('settings')
      return
    }
    setBusy('save')
    try {
      const saved = await apiFetch('/api/settings', settingsSchema, {
        method: 'PUT',
        body: JSON.stringify(payload.config),
      })
      cache.setQueryData(['settings'], saved)
      if (payload.apiKey && payload.credential) {
        try {
          const updated = await post('/api/settings/credentials', settingsSchema, payload.credential)
          cache.setQueryData(['settings'], updated)
        } catch {
          setKeyFailed(true)
          await cache.invalidateQueries({ queryKey })
          return
        }
      }
      if (keyInput.current) keyInput.current.value = ''
      setNotice('saved')
      await cache.invalidateQueries({ queryKey })
      if (baseURL) await cache.invalidateQueries({ queryKey: ['settings'] })
    } catch (cause) {
      setFailure(cause)
    } finally {
      setBusy(undefined)
    }
  }

  async function refresh() {
    setFailure(undefined)
    setRefreshFailed(false)
    setInvalid(undefined)
    setNotice(undefined)
    setBusy('refresh')
    try {
      const next = await post(refreshPath, magpieStatusSchema, {})
      cache.setQueryData(queryKey, next)
      await cache.invalidateQueries({ queryKey: ['settings'] })
    } catch {
      setRefreshFailed(true)
    } finally {
      setBusy(undefined)
    }
  }

  async function removeKey() {
    setFailure(undefined)
    setRefreshFailed(false)
    setInvalid(undefined)
    setNotice(undefined)
    setBusy('remove')
    try {
      const saved = await post('/api/settings/credentials', settingsSchema, { provider: magpieProvider, apiKey: null })
      cache.setQueryData(['settings'], saved)
      if (keyInput.current) keyInput.current.value = ''
      setNotice('keyRemoved')
      await cache.invalidateQueries({ queryKey })
    } catch (cause) {
      setFailure(cause)
    } finally {
      setBusy(undefined)
    }
  }

  const groups = data?.models.filter((model) => model.routeGroup) ?? []
  const models = data?.models.filter((model) => !model.routeGroup) ?? []
  const statusText = data
    ? data.reachable === undefined
      ? p.notChecked
      : data.reachable
        ? p.reachable(data.version)
        : p.unreachable
    : ''

  return (
    <form
      className="settings-form column magpie-settings"
      onSubmit={(event) => {
        event.preventDefault()
        void submit(event.currentTarget)
      }}
    >
      <fieldset disabled={disabled}>
        <legend>{p.settingsTitle}</legend>
        <p>{p.settingsHelp}</p>
        {error && (
          <p role="alert" className="danger">
            {noticeText(t, errorMessage(error))}
            <button type="button" onClick={() => void refetch()}>
              {t.retry}
            </button>
          </p>
        )}
        {data && settings && (
          <>
            <div className="magpie-status" data-auth={data.auth} data-reachable={data.reachable}>
              <div>
                <strong>{p.gateway(data.baseURL)}</strong>
                <span>
                  {p.authLabel}: {p.auth[data.auth]}
                  {data.auth === 'env' ? ` (${config?.apiKeyEnv ?? 'MAGPIE_API_KEY'})` : ''}
                </span>
              </div>
              <div>
                <span>{p.statusLabel}:</span> <strong>{statusText}</strong>
                {data.error && <span className="magpie-error"> {data.error}</span>}
              </div>
            </div>
            <div className="field-pair">
              <label>
                {p.baseUrl}
                <input
                  name="baseURL"
                  type="url"
                  defaultValue={config?.baseURL ?? ''}
                  placeholder={data.baseURL || p.baseUrlPlaceholder}
                  autoComplete="off"
                  spellCheck={false}
                />
              </label>
              <label>
                {p.protocol}
                <select name="protocol" defaultValue={config?.compatible ?? data.compatible}>
                  {providerProtocol.options.map((protocol) => (
                    <option key={protocol} value={protocol}>
                      {p.protocols[protocol]}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <div className="field-pair">
              <label>
                {p.envName}
                <input
                  name="apiKeyEnv"
                  defaultValue={config?.apiKeyEnv ?? ''}
                  placeholder={p.envPlaceholder}
                  autoComplete="off"
                  spellCheck={false}
                />
              </label>
              <label>
                {p.apiKey}
                <input
                  ref={keyInput}
                  name="apiKey"
                  type="password"
                  autoComplete="new-password"
                  spellCheck={false}
                  maxLength={512}
                  placeholder={data.auth === 'file' || data.auth === 'local' ? p.keepKey : undefined}
                />
              </label>
            </div>
            <div className="form-actions magpie-actions">
              {data.auth === 'file' && (
                <button type="button" disabled={disabled} onClick={() => void removeKey()}>
                  {p.removeKey}
                </button>
              )}
              <button type="button" disabled={disabled} onClick={() => void refresh()}>
                {busy === 'refresh' ? p.refreshing : p.refresh}
              </button>
              <button type="submit" className="save" disabled={disabled}>
                {busy === 'save' ? p.saving : p.save}
              </button>
            </div>
            {invalid === 'settings' && (
              <p role="alert" className="danger">
                {p.invalidSettings}
              </p>
            )}
            {invalid === 'key' && (
              <p role="alert" className="danger">
                {p.invalidKey}
              </p>
            )}
            {keyFailed && (
              <p role="alert" className="danger">
                {p.keyFailed}
              </p>
            )}
            {refreshFailed && (
              <p role="alert" className="danger">
                {p.refreshFailed}
              </p>
            )}
            {!!failure && (
              <p role="alert" className="danger">
                {noticeText(t, errorMessage(failure))}
              </p>
            )}
            {notice && <p role="status">{notice === 'saved' ? p.saved : p.keyRemoved}</p>}
            <div className="magpie-catalog">
              {data.reachable === undefined && data.models.length === 0 && <p>{p.notRefreshed}</p>}
              {data.models.length > 0 && (
                <>
                  <div className="magpie-list-title">{p.routeGroups(groups.length)}</div>
                  {groups.length > 0 ? (
                    <ul className="magpie-models">
                      {groups.map((model) => (
                        <li key={model.id} data-route-group="true">
                          <code>{model.id}</code>
                          {model.displayName && model.displayName !== model.id && <span> · {model.displayName}</span>}
                          {model.contextWindow && <span> · {p.contextWindow(model.contextWindow)}</span>}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p>{p.noGroups}</p>
                  )}
                  <div className="magpie-list-title">{p.models(models.length)}</div>
                  {models.length > 0 ? (
                    <ul className="magpie-models">
                      {models.map((model) => (
                        <li key={model.id}>
                          <code>{model.id}</code>
                          {model.displayName && model.displayName !== model.id && <span> · {model.displayName}</span>}
                          {model.contextWindow && <span> · {p.contextWindow(model.contextWindow)}</span>}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p>{p.noModels}</p>
                  )}
                </>
              )}
              {data.models.length === 0 && data.reachable !== undefined && <p>{p.noModels}</p>}
            </div>
          </>
        )}
      </fieldset>
    </form>
  )
}
