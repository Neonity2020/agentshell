import { useQueryClient } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { useState } from 'react'
import { DeepSeekSetupDialog } from '../components/layout/DeepSeekSetup'
import { ModelField, parseModel } from '../components/layout/ModelField'
import { Header, Toasts } from '../components/layout/Status'
import { apiFetch, errorMessage, post } from '../lib/api'
import { useSettings } from '../lib/session'
import { type Settings, settingsSchema, updateSettingsSchema } from '../shared/protocol'

function SettingsForm({ initial }: { initial: Settings }) {
  const cache = useQueryClient()
  const [saving, setSaving] = useState(false)
  const [toast, setToast] = useState('')
  const [error, setError] = useState('')
  const [provider, setProvider] = useState(initial.defaultModel.provider)
  const [setupOpen, setSetupOpen] = useState(false)
  const names = new Set([provider, ...Object.keys(initial.providers), 'deepseek', 'anthropic', 'openai'])
  const deepseekSource = initial.credentials?.deepseek

  async function removeDeepSeekKey() {
    setError('')
    setSaving(true)
    try {
      const saved = await post('/api/settings/credentials', settingsSchema, { provider: 'deepseek', apiKey: null })
      cache.setQueryData(['settings'], saved)
      setToast('Saved DeepSeek API Key removed')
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
    if (!defaultModel || compactionModel === undefined) return setError('Use provider/model for each model ID.')
    const providers: Settings['providers'] = {}
    for (const name of names) {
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
    if (!result.success)
      return setError(
        'Check the window and threshold. Use environment variable names and plain HTTP(S) URLs without credentials, queries or fragments.',
      )
    setError('')
    setSaving(true)
    try {
      const saved = await apiFetch('/api/settings', settingsSchema, {
        method: 'PUT',
        body: JSON.stringify(result.data),
      })
      cache.setQueryData(['settings'], saved)
      setToast('Settings saved')
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      setSaving(false)
    }
  }
  return (
    <>
      <form
        className="settings-form column"
        onSubmit={(event) => {
          event.preventDefault()
          void submit(event.currentTarget)
        }}
      >
        <fieldset disabled={saving}>
          <legend>New sessions</legend>
          <div className="field-pair">
            <ModelField
              name="defaultModel"
              label="Default model"
              model={initial.defaultModel}
              models={initial.models}
              onChange={(value) => {
                const ref = parseModel(value)
                if (ref) setProvider(ref.provider)
              }}
            />
            <label>
              Tool approval
              <select name="approvalMode" defaultValue={initial.approvalMode}>
                <option value="ask">Ask before writes and commands</option>
                <option value="auto">Allow automatically</option>
              </select>
            </label>
          </div>
          <p>
            Enter a provider/model ID or choose a saved model. Shell commands run with your user permissions, without a
            sandbox.
          </p>
        </fieldset>
        <fieldset disabled={saving}>
          <legend>Context</legend>
          <div className="field-pair">
            <label>
              Default window (tokens)
              <input name="contextWindow" type="number" min="1" required defaultValue={initial.contextWindow} />
            </label>
            <label>
              Compaction threshold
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
          <p>
            Use a value above 0 and up to 1. At 0.7, earlier messages are summarized when usage exceeds 70% of the
            window.
          </p>
          <ModelField
            name="compactionModel"
            label="Summary model (optional)"
            model={initial.compactionModel}
            models={initial.models}
            optional
          />
          <p>The summary model must use the session’s provider. Otherwise the session model handles summaries.</p>
        </fieldset>
        <fieldset disabled={saving}>
          <legend>Providers</legend>
          <p>
            Enter the environment variable name only. Keep keys in the server environment or private auth.json file.
          </p>
          <div className="credential-status" data-source={deepseekSource ?? 'missing'}>
            <div>
              <strong>DeepSeek API Key</strong>
              <span className="credential-source">
                {deepseekSource === 'env'
                  ? 'Configured via environment variable'
                  : deepseekSource === 'file'
                    ? 'Saved in auth.json (0600)'
                    : 'Not configured'}
              </span>
            </div>
            <div className="setup-card-actions">
              <button type="button" className={deepseekSource ? '' : 'save'} onClick={() => setSetupOpen(true)}>
                {deepseekSource ? 'Update API Key' : 'Set up API Key'}
              </button>
              {deepseekSource === 'file' && (
                <button type="button" onClick={() => void removeDeepSeekKey()}>
                  Remove key
                </button>
              )}
            </div>
          </div>
          {Array.from(names, (name) => {
            const config = initial.providers[name]
            return (
              <details key={name}>
                <summary>{name}</summary>
                <div className="field-pair">
                  <label>
                    Key environment variable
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
                    Base URL
                    <input
                      type="url"
                      name={`url:${name}`}
                      defaultValue={config?.baseURL ?? ''}
                      placeholder={name === 'deepseek' ? 'https://api.deepseek.com/anthropic/v1' : 'Provider default'}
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
                    OpenAI-compatible chat endpoint
                  </label>
                )}
              </details>
            )
          })}
        </fieldset>
        {error && (
          <p role="alert" className="danger">
            {error}
          </p>
        )}
        <div className="form-actions">
          <button type="submit" className="save" disabled={saving}>
            {saving ? 'Saving…' : 'Save settings'}
          </button>
        </div>
        <Toasts message={toast} dismiss={setToast} />
      </form>
      <DeepSeekSetupDialog
        open={setupOpen}
        initialStep={deepseekSource ? 2 : 1}
        source={deepseekSource}
        onClose={() => setSetupOpen(false)}
        onSaved={() => setToast('DeepSeek API Key saved')}
      />
    </>
  )
}

function SettingsPage() {
  const { data, error, isLoading, refetch } = useSettings()
  return (
    <>
      <Header title="Settings" connection={error ? 'closed' : isLoading ? 'connecting' : 'live'} />
      <section className="settings-page">
        {isLoading && <p className="column muted">Loading settings…</p>}
        {error && (
          <div className="column notice" role="alert">
            {errorMessage(error)}
            <button type="button" onClick={() => refetch()}>
              Retry
            </button>
          </div>
        )}
        {data && <SettingsForm initial={data} />}
      </section>
    </>
  )
}

export const Route = createFileRoute('/settings')({ component: SettingsPage })
