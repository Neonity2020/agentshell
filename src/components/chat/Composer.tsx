import { type ReactNode, useLayoutEffect, useRef, useState } from 'react'
import { useMessages } from '../../lib/i18n'
import { type Notice, noticeText } from '../../lib/messages'
import type { Draft, SendMode } from '../../lib/session'
import { MAX_BODY, MAX_IMAGE, mediaType } from '../../shared/protocol'
import { Icon } from '../layout/Icon'
import { Attachment, PreviewImage } from '../layout/PreviewImage'

interface Props {
  draft: Draft
  onChange(draft: Draft): void
  onSend(draft: Draft, mode: SendMode): void
  onStop?(): void
  disabled: boolean
  sending: boolean
  modelPicker?: ReactNode
  children: ReactNode
}

type Shortcut = Pick<KeyboardEvent, 'key' | 'isComposing' | 'keyCode' | 'shiftKey' | 'ctrlKey' | 'metaKey'>
export function sendMode(event: Shortcut): SendMode | undefined {
  if (event.key !== 'Enter' || event.shiftKey || event.isComposing || event.keyCode === 229) return
  return event.metaKey || event.ctrlKey ? 'queue' : 'steer'
}

export function Composer({ draft, onChange, onSend, onStop, disabled, sending, modelPicker, children }: Props) {
  const t = useMessages()
  const input = useRef<HTMLTextAreaElement>(null)
  const [error, setError] = useState<Notice>('')
  const canSend = !disabled && !sending && !!(draft.text.trim() || draft.images.length)

  useLayoutEffect(() => {
    const el = input.current
    if (!el) return
    el.style.height = 'auto'
    if (draft.text) el.style.height = `${el.scrollHeight}px`
  }, [draft.text])

  useLayoutEffect(() => {
    if (!disabled && !sending) input.current?.focus()
  }, [disabled, sending])

  function submit(mode: SendMode) {
    if (!canSend) return
    setError('')
    onSend(draft, mode)
  }

  function attach(files: FileList) {
    if (disabled || sending || !files.length) return
    const images = [...draft.images, ...Array.from(files, (file) => ({ id: crypto.randomUUID(), file }))]
    let encoded = 0
    for (const image of images) {
      if ('path' in image) continue
      const { type, size } = image.file
      if (!mediaType.safeParse(type).success || !size || size > MAX_IMAGE) return setError({ key: 'invalidImage' })
      encoded += 4 * Math.ceil(size / 3)
    }
    if (encoded >= MAX_BODY) return setError({ key: 'imagesTooLarge' })
    setError('')
    onChange({ ...draft, images })
    input.current?.focus()
  }

  return (
    <fieldset
      className="composer"
      aria-label={t.messageComposer}
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes('Files')) event.preventDefault()
      }}
      onDrop={(event) => {
        if (!event.dataTransfer.files.length) return
        event.preventDefault()
        // React also bubbles drops from dialogs rendered in a portal outside the composer.
        if (event.nativeEvent.composedPath().includes(event.currentTarget)) attach(event.dataTransfer.files)
      }}
    >
      {error && (
        <p className="danger" role="alert">
          {noticeText(t, error)}
        </p>
      )}
      {!!draft.images.length && (
        <div className="attachments">
          {draft.images.map((image, index) => (
            <button
              className="attachment"
              type="button"
              key={'path' in image ? image.path : image.id}
              disabled={disabled || sending}
              aria-label={t.removeImage(index + 1)}
              onClick={() => {
                setError('')
                onChange({ ...draft, images: draft.images.filter((_, i) => i !== index) })
                input.current?.focus()
              }}
            >
              {'path' in image ? (
                <Attachment file={image.path} label={`${t.image} ${index + 1}`} />
              ) : (
                <PreviewImage blob={image.file} file={image.file.name} />
              )}
              <Icon name="close" />
            </button>
          ))}
        </div>
      )}
      <textarea
        ref={input}
        rows={2}
        aria-label={t.message}
        disabled={disabled}
        readOnly={sending}
        placeholder={onStop ? t.busyPlaceholder : t.placeholder}
        value={draft.text}
        onPaste={(event) => {
          if (!event.clipboardData.files.length) return
          event.preventDefault()
          attach(event.clipboardData.files)
        }}
        onChange={(event) => onChange({ ...draft, text: event.target.value })}
        onKeyDown={(event) => {
          const mode = sendMode(event.nativeEvent)
          if (!mode) return
          event.preventDefault()
          if (!event.repeat) submit(mode)
        }}
      />
      <div className="composer-bar">
        {children}
        <div className="composer-actions">
          {modelPicker}
          {onStop ? (
            <button
              type="button"
              className="send stop"
              disabled={disabled}
              onClick={onStop}
              aria-label={t.stop}
              title={t.stop}
            >
              <Icon name="stop" size={20} />
            </button>
          ) : (
            <button
              type="button"
              className="send"
              disabled={!canSend}
              onClick={() => submit('steer')}
              aria-label={t.send}
              title={`${t.send} (Enter)`}
            >
              <Icon name="send" size={20} />
            </button>
          )}
        </div>
      </div>
    </fieldset>
  )
}
