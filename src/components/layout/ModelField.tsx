import { useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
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
}: {
  name: string
  label: string
  model?: ModelRef
  models: ModelRef[]
  optional?: boolean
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
  const { data, isLoading, error: loadError } = useSettings()
  const menuId = useId()
  const menu = useRef<HTMLDivElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const [error, setError] = useState<Notice>('')
  const [saving, setSaving] = useState(false)
  const current = modelName(model)
  const catalog = open ? [model, ...(data?.models ?? []).filter((item) => modelName(item) !== current)] : []
  const custom = parseModel(query.trim())
  // Enter should prefer a full provider/model ID even when other IDs share its prefix.
  const exact = custom && (catalog.find((item) => modelName(item) === modelName(custom)) ?? custom)
  const term = query.trim().toLowerCase()
  const options = catalog.filter((item) => item !== exact && modelName(item).toLowerCase().includes(term))
  if (exact) options.unshift(exact)
  const selected = options[active]
  const activeId = open && selected ? `${menuId}-${active}` : undefined

  useEffect(() => {
    if (disabled) menu.current?.hidePopover()
  }, [disabled])

  useEffect(() => {
    if (activeId) document.getElementById(activeId)?.scrollIntoView({ block: 'nearest' })
  }, [activeId])

  async function choose({ provider, id }: ModelRef) {
    if (disabled || saving) return
    if (provider === model.provider && id === model.id) return menu.current?.hidePopover()
    setError('')
    setSaving(true)
    try {
      await post(`${path}/model`, stateResponseSchema, { model: { provider, id } })
      menu.current?.hidePopover()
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
        aria-haspopup="listbox"
        aria-expanded={open}
        popoverTarget={menuId}
        title={current}
        disabled={disabled || saving}
      >
        <span>{model.id}</span>
        <Icon name="down" size={13} />
      </button>
      {createPortal(
        <div
          id={menuId}
          ref={menu}
          className="model-popover"
          popover="auto"
          onToggle={(event) => {
            const visible = event.newState === 'open'
            setOpen(visible)
            if (visible) return search.current?.focus()
            setQuery('')
            setActive(0)
            setError('')
          }}
        >
          <div className="model-search">
            <Icon name="search" size={15} />
            <input
              ref={search}
              role="combobox"
              aria-label={t.sessionModel}
              aria-autocomplete="list"
              aria-expanded={open}
              aria-controls={`${menuId}-list`}
              aria-activedescendant={activeId}
              autoComplete="off"
              spellCheck={false}
              placeholder={t.searchModels}
              value={query}
              readOnly={saving}
              onChange={(event) => {
                setQuery(event.target.value)
                setActive(0)
                setError('')
              }}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return
                if (event.key === 'Tab') menu.current?.hidePopover()
                if (!options.length) return
                if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                  event.preventDefault()
                  const delta = event.key === 'ArrowDown' ? 1 : -1
                  setActive((active + delta + options.length) % options.length)
                } else if (event.key === 'Enter' && selected) {
                  event.preventDefault()
                  void choose(selected)
                }
              }}
            />
          </div>
          <div id={`${menuId}-list`} role="listbox" aria-label={t.switchModel} aria-busy={saving || isLoading}>
            {open &&
              options.map((item, index) => (
                <button
                  type="button"
                  role="option"
                  id={`${menuId}-${index}`}
                  key={modelName(item)}
                  title={modelName(item)}
                  aria-label={modelName(item)}
                  tabIndex={-1}
                  aria-selected={item === model}
                  data-active={active === index}
                  disabled={disabled || saving}
                  onClick={() => void choose(item)}
                >
                  <span>
                    <span className="muted">{item.provider}/</span>
                    {item.id}
                  </span>
                  {item === model && <Icon name="check" />}
                  {item === custom && <Icon name="plus" />}
                </button>
              ))}
          </div>
          {isLoading && <p>{t.loading}</p>}
          {!isLoading && !options.length && <p>{t.noModelsFound}</p>}
          {(error || loadError) && (
            <p className="danger" role="alert">
              {noticeText(t, error || errorMessage(loadError))}
            </p>
          )}
        </div>,
        document.body,
      )}
    </>
  )
}
