import { useQueryClient } from '@tanstack/react-query'
import { createFileRoute, Link, Outlet, useMatch } from '@tanstack/react-router'
import { useContext, useState } from 'react'
import { DeepSeekSetupDialog } from '../components/layout/DeepSeekSetup'
import { ExtensionsSettings } from '../components/layout/Extensions'
import { Icon } from '../components/layout/Icon'
import { MagpieSettings } from '../components/layout/MagpieSettings'
import { ModelField, parseModel } from '../components/layout/ModelField'
import { ProviderSetup } from '../components/layout/ProviderSetup'
import { Header, parseTheme, ThemePreference, Toasts } from '../components/layout/Status'
import { WebSearchSettings } from '../components/layout/WebSearch'
import { apiFetch, errorMessage, post } from '../lib/api'
import { modelName } from '../lib/format'
import { Language, useMessages } from '../lib/i18n'
import { localeNames, type Notice, noticeText } from '../lib/messages'
import { personaMessages } from '../lib/persona-messages'
import { useSettings } from '../lib/session'
import { builtinProviders, localeSchema, type Settings, settingsSchema, updateSettingsSchema } from '../shared/protocol'
import '../components/layout/persona.css'

export function InterfaceSettings({
  desktop = typeof window !== 'undefined' && !!window.agentShell,
}: {
  desktop?: boolean
}) {
  const t = useMessages()
  const { theme, setTheme } = useContext(ThemePreference)
  const locale = useContext(Language)
  return (
    <div className="settings-form column">
      <fieldset>
        <legend>{t.interface}</legend>
        <div className="field-pair">
          <label>
            {t.theme}
            <select aria-label={t.theme} value={theme} onChange={(event) => setTheme(parseTheme(event.target.value))}>
              <option value="dark">{t.dark}</option>
              <option value="light">{t.light}</option>
              <option value="system">{t.system}</option>
            </select>
          </label>
          {desktop && (
            <label>
              {t.language}
              <select
                aria-label={t.language}
                value={locale}
                onChange={(event) => {
                  const next = localeSchema.safeParse(event.target.value).data
                  if (next) window.agentShell?.setLocale(next)
                }}
              >
                {localeSchema.options.map((value) => (
                  <option key={value} value={value} lang={value}>
                    {localeNames[value]}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
        <p>{t.interfaceHelp}</p>
      </fieldset>
    </div>
  )
}

function SettingsForm({ initial }: { initial: Settings }) {
  const t = useMessages()
  const cache = useQueryClient()
  const [saving, setSaving] = useState(false)
  const [toast, setToast] = useState<Notice>('')
  const [error, setError] = useState<Notice>('')
  const [setupOpen, setSetupOpen] = useState(false)
  const deepseekSource = initial.credentials?.deepseek

  async function removeKey(provider: string) {
    setError('')
    setSaving(true)
    try {
      const saved = await post('/api/settings/credentials', settingsSchema, { provider, apiKey: null })
      cache.setQueryData(['settings'], saved)
      setToast({ key: 'keyRemoved' })
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      setSaving(false)
    }
  }

  async function submit(form: HTMLFormElement) {
    const data = new FormData(form)
    const defaultModel = parseModel(data.get('defaultModel'))
    const summary = data.get('compactionModel')
    const compactionModel = summary ? parseModel(summary) : null
    if (!defaultModel || compactionModel === undefined) return setError({ key: 'invalidModels' })
    const providers: Settings['providers'] = {}
    for (const name of builtinProviders) {
      const original = initial.providers[name]
      const apiKeyEnv = String(data.get(`env:${name}`) ?? '').trim() || undefined
      const baseURL = String(data.get(`url:${name}`) ?? '').trim() || null
      const compatible = data.has(`compatible:${name}`) ? 'openai' : undefined
      if (
        apiKeyEnv !== original?.apiKeyEnv ||
        baseURL !== (original?.baseURL ?? null) ||
        compatible !== original?.compatible
      )
        providers[name] = { apiKeyEnv, baseURL, compatible }
    }
    const result = updateSettingsSchema.safeParse({
      defaultModel,
      compactionModel,
      approvalMode: data.get('approvalMode'),
      contextWindow: Number(data.get('contextWindow')),
      compactionThreshold: Number(data.get('compactionThreshold')),
      ...(Object.keys(providers).length > 0 ? { providers } : {}),
    })
    if (!result.success) return setError({ key: 'invalidSettings' })
    setError('')
    setSaving(true)
    try {
      const saved = await apiFetch('/api/settings', settingsSchema, {
        method: 'PUT',
        body: JSON.stringify(result.data),
      })
      cache.setQueryData(['settings'], saved)
      setToast({ key: 'settingsSaved' })
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      setSaving(false)
    }
  }
  return (
    <>
      <ProviderSetup
        settings={initial}
        disabled={saving}
        removeKey={removeKey}
        onSaved={() => setToast({ key: 'settingsSaved' })}
      />
      <form
        className="settings-form column"
        onSubmit={(event) => {
          event.preventDefault()
          void submit(event.currentTarget)
        }}
      >
        <fieldset disabled={saving}>
          <legend>{t.newSessions}</legend>
          <div className="field-pair">
            <ModelField
              key={modelName(initial.defaultModel)}
              name="defaultModel"
              label={t.defaultModel}
              model={initial.defaultModel}
              models={initial.models}
            />
            <label>
              {t.toolApproval}
              <select name="approvalMode" defaultValue={initial.approvalMode}>
                <option value="ask">{t.ask}</option>
                <option value="auto">{t.automatic}</option>
              </select>
            </label>
          </div>
          <p>{t.modelHelp}</p>
        </fieldset>
        <fieldset disabled={saving}>
          <legend>{t.context}</legend>
          <div className="field-pair">
            <label>
              {t.defaultWindow}
              <input name="contextWindow" type="number" min="1" required defaultValue={initial.contextWindow} />
            </label>
            <label>
              {t.threshold}
              <input
                name="compactionThreshold"
                type="number"
                min="0"
                max="1"
                step="any"
                required
                defaultValue={initial.compactionThreshold}
              />
            </label>
          </div>
          <p>{t.thresholdHelp}</p>
          <ModelField
            name="compactionModel"
            label={t.summaryModel}
            model={initial.compactionModel}
            models={initial.models}
            optional
          />
          <p>{t.summaryHelp}</p>
        </fieldset>
        <fieldset disabled={saving}>
          <legend>{t.providers}</legend>
          <p>{t.providerHelp}</p>
          <div className="credential-status" data-source={deepseekSource ?? 'missing'}>
            <div>
              <strong>{t.deepseekKey}</strong>
              <span className="credential-source">
                {deepseekSource === 'env' ? t.keyEnv : deepseekSource === 'file' ? t.keyFile : t.noKey}
              </span>
            </div>
            <div className="setup-card-actions">
              <button type="button" className={deepseekSource ? '' : 'save'} onClick={() => setSetupOpen(true)}>
                {deepseekSource ? t.updateKey : t.setupKey}
              </button>
              {deepseekSource === 'file' && (
                <button type="button" onClick={() => void removeKey('deepseek')}>
                  {t.removeKey}
                </button>
              )}
            </div>
          </div>
          {builtinProviders.map((name) => {
            const config = initial.providers[name]
            return (
              <details key={name}>
                <summary>{name}</summary>
                <div className="field-pair">
                  <label>
                    {t.envName}
                    <input
                      name={`env:${name}`}
                      defaultValue={config?.apiKeyEnv}
                      autoComplete="off"
                      spellCheck={false}
                      placeholder={
                        name === 'anthropic'
                          ? 'ANTHROPIC_API_KEY'
                          : name === 'deepseek'
                            ? 'DEEPSEEK_API_KEY'
                            : 'OPENAI_API_KEY'
                      }
                    />
                  </label>
                  <label>
                    {t.baseUrl}
                    <input
                      type="url"
                      name={`url:${name}`}
                      defaultValue={config?.baseURL ?? ''}
                      placeholder={name === 'deepseek' ? 'https://api.deepseek.com/anthropic/v1' : t.providerDefault}
                      autoComplete="off"
                    />
                  </label>
                </div>
                {name !== 'anthropic' && (
                  <label className="compatible">
                    <input
                      type="checkbox"
                      name={`compatible:${name}`}
                      defaultChecked={config?.compatible === 'openai'}
                    />
                    {t.compatible}
                  </label>
                )}
              </details>
            )
          })}
        </fieldset>
        {error && (
          <p role="alert" className="danger">
            {noticeText(t, error)}
          </p>
        )}
        <div className="form-actions">
          <button type="submit" className="save" disabled={saving}>
            {saving ? t.saving : t.saveSettings}
          </button>
        </div>
        <Toasts message={toast} dismiss={setToast} />
      </form>
      <DeepSeekSetupDialog
        open={setupOpen}
        initialStep={deepseekSource ? 2 : 1}
        source={deepseekSource}
        onClose={() => setSetupOpen(false)}
        onSaved={() => setToast({ key: 'keySaved' })}
      />
    </>
  )
}

function SettingsPage() {
  const t = useMessages()
  const p = personaMessages[useContext(Language)]
  const persona = useMatch({ from: '/settings/persona', shouldThrow: false })
  const { data, error, isLoading, refetch } = useSettings()
  return (
    <>
      <Header title={t.settings} connection={error ? 'closed' : isLoading ? 'connecting' : 'live'} />
      <nav className="settings-nav settings-form column" aria-label={t.settings}>
        <Link to="/settings" activeOptions={{ exact: true }}>
          <Icon name="settings" />
          {p.general}
        </Link>
        <Link to="/settings/persona">
          <Icon name="persona" />
          {p.page}
        </Link>
      </nav>
      <section className="settings-page" hidden={!!persona}>
        <InterfaceSettings />
        {isLoading && <p className="column muted">{t.loadingSettings}</p>}
        {error && (
          <div className="column notice" role="alert">
            {noticeText(t, errorMessage(error))}
            <button type="button" onClick={() => refetch()}>
              {t.retry}
            </button>
          </div>
        )}
        {data && <SettingsForm initial={data} />}
        <MagpieSettings />
        <WebSearchSettings />
        <ExtensionsSettings />
      </section>
      <Outlet />
    </>
  )
}

export const Route = createFileRoute('/settings')({ component: SettingsPage })
