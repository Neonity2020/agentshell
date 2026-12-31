import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useId, useRef, useState } from 'react'
import { errorMessage, post } from '../../lib/api'
import { useMessages } from '../../lib/i18n'
import { type Notice, noticeText } from '../../lib/messages'
import { type CredentialSource, type Settings, settingsSchema } from '../../shared/protocol'
import { Icon } from './Icon'
import './settings.css'

export const DEEPSEEK_CONSOLE_URL = 'https://platform.deepseek.com/api_keys'

export function DeepSeekSetupCard({ onOpen, onDismiss }: { onOpen(): void; onDismiss(): void }) {
  const t = useMessages()
  return (
    <section className="setup-card" aria-label={t.setupLabel}>
      <div>
        <strong>{t.connectKey}</strong>
        <p className="muted">
          {t.defaultPrefix}
          <code>deepseek/deepseek-flash</code>
          {t.defaultSuffix}
          <code>~/.agentshell/auth.json</code>
          {t.storageSuffix}
        </p>
      </div>
      <div className="setup-card-actions">
        <button type="button" className="save" onClick={onOpen}>
          {t.setupKey}
        </button>
        <button type="button" onClick={onDismiss}>
          {t.dismiss}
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
  const t = useMessages()
  const dialog = useRef<HTMLDialogElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const cache = useQueryClient()
  const keyId = useId()
  const steps = [t.getKey, t.enterKey, t.ready]
  const [step, setStep] = useState<1 | 2 | 3>(initialStep)
  const [key, setKey] = useState('')
  const [show, setShow] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<Notice>('')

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
      setError({ key: 'missingKey' })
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
      aria-label={t.setupLabel}
      onClose={handleClose}
      onCancel={(event) => {
        if (saving) event.preventDefault()
      }}
    >
      <header className="setup-header">
        <h2>{t.setupTitle}</h2>
        <button type="button" aria-label={t.closeDialog} disabled={saving} onClick={() => dialog.current?.close()}>
          <Icon name="close" />
        </button>
      </header>
      <ol className="setup-steps" aria-label={t.steps}>
        {steps.map((label, index) => {
          const number = index + 1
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
          <p>{t.keyIntro}</p>
          <ol className="setup-instructions">
            <li>{t.signIn}</li>
            <li>{t.createKey}</li>
            <li>{t.returnToApp}</li>
          </ol>
          <div className="setup-actions">
            <a href={DEEPSEEK_CONSOLE_URL} target="_blank" rel="noreferrer" className="setup-link">
              {t.openConsole} ↗
            </a>
            <button type="button" className="save" onClick={() => setStep(2)}>
              {t.haveKey} →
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
          <label htmlFor={keyId}>{t.deepseekKey}</label>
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
              aria-label={show ? t.hideKey : t.showKey}
              onClick={() => setShow((current) => !current)}
            >
              {show ? t.hide : t.show}
            </button>
          </div>
          {prefixWarning && <p className="setup-hint">{t.prefixWarning}</p>}
          <p className="muted">
            {t.savePrefix}
            <code>~/.agentshell/auth.json</code>
            {t.mode}
            <code>0600</code>
            {t.saveSuffix}
          </p>
          {source === 'env' && (
            <p className="setup-hint">
              <code>DEEPSEEK_API_KEY</code>
              {t.envPriority}
              <code>auth.json</code>
              {t.period}
            </p>
          )}
          {error && (
            <p role="alert" className="danger">
              {noticeText(t, error)}
            </p>
          )}
          <div className="setup-actions">
            <button type="button" disabled={saving} onClick={() => setStep(1)}>
              ← {t.back}
            </button>
            <button type="submit" className="save" disabled={saving}>
              {saving ? t.saving : t.saveKey}
            </button>
          </div>
        </form>
      )}
      {step === 3 && (
        <div className="setup-body">
          <p className="setup-success" role="status">
            ✓ {t.notices.keySaved}
          </p>
          <p className="muted">
            <code>deepseek/deepseek-flash</code>
            {t.modelReady}
          </p>
          <div className="setup-actions">
            <button type="button" className="save" onClick={() => dialog.current?.close()}>
              {t.startChat}
            </button>
          </div>
        </div>
      )}
    </dialog>
  )
}
