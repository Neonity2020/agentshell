import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useId, useRef, useState } from 'react'
import { errorMessage, post } from '../../lib/api'
import { type CredentialSource, type Settings, settingsSchema } from '../../shared/protocol'
import { Icon } from './Icon'
import './settings.css'

export const DEEPSEEK_CONSOLE_URL = 'https://platform.deepseek.com/api_keys'
const steps = ['Get Key', 'Enter Key', 'Ready'] as const

export function DeepSeekSetupCard({ onOpen, onDismiss }: { onOpen(): void; onDismiss(): void }) {
  return (
    <section className="setup-card" aria-label="DeepSeek API Key setup">
      <div>
        <strong>Connect your DeepSeek API Key</strong>
        <p className="muted">
          The default model (<code>deepseek/deepseek-flash</code>) needs an API key. It is stored locally in{' '}
          <code>~/.agentshell/auth.json</code> (0600) and never sent to browsers or logs.
        </p>
      </div>
      <div className="setup-card-actions">
        <button type="button" className="save" onClick={onOpen}>
          Set up API Key
        </button>
        <button type="button" onClick={onDismiss}>
          Dismiss
        </button>
      </div>
    </section>
  )
}

export function DeepSeekSetupDialog({
  open,
  initialStep = 1,
  source,
  onClose,
  onSaved,
}: {
  open: boolean
  initialStep?: 1 | 2
  source?: CredentialSource
  onClose(): void
  onSaved?(settings: Settings): void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const cache = useQueryClient()
  const keyId = useId()
  const [step, setStep] = useState<1 | 2 | 3>(initialStep)
  const [key, setKey] = useState('')
  const [show, setShow] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    const node = dialog.current
    if (!node) return
    if (open) {
      setStep(initialStep)
      setKey('')
      setShow(false)
      setError('')
      if (!node.open) node.showModal()
    } else if (node.open) {
      node.close()
    }
  }, [open, initialStep])

  useEffect(() => {
    if (open && step === 2) input.current?.focus()
  }, [open, step])

  function handleClose() {
    setKey('')
    setShow(false)
    setError('')
    setSaving(false)
    onClose()
  }

  async function submit() {
    const trimmed = key.trim()
    if (!trimmed) {
      setError('Paste your DeepSeek API Key before saving.')
      return
    }
    setError('')
    setSaving(true)
    try {
      const saved = await post('/api/settings/credentials', settingsSchema, { provider: 'deepseek', apiKey: trimmed })
      cache.setQueryData(['settings'], saved)
      setKey('')
      setShow(false)
      onSaved?.(saved)
      setStep(3)
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      setSaving(false)
    }
  }

  const trimmed = key.trim()
  const prefixWarning = trimmed.length > 0 && !trimmed.startsWith('sk-')

  return (
    <dialog
      ref={dialog}
      className="setup-dialog"
      aria-label="DeepSeek API Key setup"
      onClose={handleClose}
      onCancel={(event) => {
        if (saving) event.preventDefault()
      }}
    >
      <header className="setup-header">
        <h2>DeepSeek API Key Setup</h2>
        <button type="button" aria-label="Close dialog" disabled={saving} onClick={() => dialog.current?.close()}>
          <Icon name="close" />
        </button>
      </header>
      <ol className="setup-steps" aria-label="Setup steps">
        {steps.map((label, index) => {
          const number = (index + 1) as 1 | 2 | 3
          return (
            <li key={label} aria-current={step === number ? 'step' : undefined} data-done={step > number}>
              <span>{step > number ? '✓' : number}</span>
              {label}
            </li>
          )
        })}
      </ol>
      {step === 1 && (
        <div className="setup-body">
          <p>Create or copy an API key from DeepSeek Platform to enable the default model.</p>
          <ol className="setup-instructions">
            <li>Open the DeepSeek API Keys page in your browser and sign in.</li>
            <li>Click Create API key, give it a name, and copy the key (starts with sk-).</li>
            <li>Come back here and save it locally for AgentShell.</li>
          </ol>
          <div className="setup-actions">
            <a href={DEEPSEEK_CONSOLE_URL} target="_blank" rel="noreferrer" className="setup-link">
              Open DeepSeek Console ↗
            </a>
            <button type="button" className="save" onClick={() => setStep(2)}>
              I have my key →
            </button>
          </div>
        </div>
      )}
      {step === 2 && (
        <form
          className="setup-body"
          onSubmit={(event) => {
            event.preventDefault()
            void submit()
          }}
        >
          <label htmlFor={keyId}>DeepSeek API Key</label>
          <div className="setup-key-row">
            <input
              ref={input}
              id={keyId}
              name="apiKey"
              type={show ? 'text' : 'password'}
              value={key}
              onChange={(event) => setKey(event.target.value)}
              placeholder="sk-..."
              autoComplete="off"
              spellCheck={false}
              required
              disabled={saving}
            />
            <button
              type="button"
              aria-pressed={show}
              aria-label={show ? 'Hide API key' : 'Show API key'}
              onClick={() => setShow((current) => !current)}
            >
              {show ? 'Hide' : 'Show'}
            </button>
          </div>
          {prefixWarning && (
            <p className="setup-hint">DeepSeek API keys normally start with “sk-”. Double-check before saving.</p>
          )}
          <p className="muted">
            Saved atomically to <code>~/.agentshell/auth.json</code> with mode <code>0600</code>. It is never echoed
            back to the browser or written to logs.
          </p>
          {source === 'env' && (
            <p className="setup-hint">
              <code>DEEPSEEK_API_KEY</code> is currently set in the server environment and takes precedence over{' '}
              <code>auth.json</code>.
            </p>
          )}
          {error && (
            <p role="alert" className="danger">
              {error}
            </p>
          )}
          <div className="setup-actions">
            <button type="button" disabled={saving} onClick={() => setStep(1)}>
              ← Back
            </button>
            <button type="submit" className="save" disabled={saving}>
              {saving ? 'Saving…' : 'Save API Key'}
            </button>
          </div>
        </form>
      )}
      {step === 3 && (
        <div className="setup-body">
          <p className="setup-success" role="status">
            ✓ DeepSeek API Key saved
          </p>
          <p className="muted">
            <code>deepseek/deepseek-flash</code> (1M context window) is ready to use immediately — no restart required.
          </p>
          <div className="setup-actions">
            <button type="button" className="save" onClick={() => dialog.current?.close()}>
              Start chatting
            </button>
          </div>
        </div>
      )}
    </dialog>
  )
}
