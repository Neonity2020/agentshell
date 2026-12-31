import { memo, useLayoutEffect, useRef, useState } from 'react'
import { z } from 'zod'
import { duration, tokens } from '../../lib/format'
import { useMessages } from '../../lib/i18n'
import { usePacer } from '../../lib/pacer'
import type { TimelineItem } from '../../lib/reducer'
import { Attachment } from '../layout/PreviewImage'
import { AssistantMessage } from './AssistantMessage'
import { ToolGroup } from './Tools'

function nearBottom(el: HTMLElement) {
  return el.scrollHeight - el.scrollTop - el.clientHeight < 48
}

function UserMessage({ item }: { item: Extract<TimelineItem, { kind: 'user' }> }) {
  const t = useMessages()
  return (
    <div className="user-message">
      {item.text}
      {item.attachments?.length ? (
        <div className="attachments">
          {item.attachments.map((file, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: a delivered attachment list is immutable and may repeat a path.
            <Attachment key={`${file}-${i}`} file={file} label={`${t.image} ${i + 1}`} />
          ))}
        </div>
      ) : (
        !!item.images && <small> · {t.images(item.images)}</small>
      )}
    </div>
  )
}

const Entry = memo(function Entry({ item }: { item: TimelineItem }) {
  const t = useMessages()
  switch (item.kind) {
    case 'user':
      return item.queued ? null : <UserMessage item={item} />
    case 'assistant':
      return <AssistantMessage item={item} />
    case 'tools':
      return <ToolGroup group={item} />
    case 'divider':
      return (
        <div className="divider">
          {t.compacted} · {tokens(item.beforeTokens)} → {tokens(item.afterTokens)} tokens
        </div>
      )
    case 'error':
      return <div className="notice danger">{item.message}</div>
    case 'turn_end':
      return (
        <div className="divider">
          {t.elapsed(t.turn[item.status], duration(item.durationMs, t))}
          {item.commands > 0 && ` · ${t.commands(item.commands)}`}
          {item.status !== 'interrupted' && item.failures > 0 && ` · ${t.failed(item.failures)}`}
        </div>
      )
  }
})

export function Transcript({
  sessionId,
  items,
  pendingText,
  reveal,
}: {
  sessionId: string
  items: TimelineItem[]
  pendingText: string
  reveal(count: number): void
}) {
  const t = useMessages()
  const log = useRef<HTMLDivElement>(null)
  const top = useRef(0)
  const touchY = useRef<number>(undefined)
  const [stuck, setStuck] = useState(true)
  const hasItems = items.length > 0
  usePacer(log, pendingText, reveal)

  function detach() {
    if (log.current && log.current.scrollTop > 0) setStuck(false)
  }

  useLayoutEffect(() => {
    const el = log.current
    if (!el || !stuck) return
    const toBottom = () => {
      el.scrollTop = el.scrollHeight
      top.current = el.scrollTop
    }
    toBottom()
    // Content and composer size can change independently, including after an image decodes.
    const observer = new ResizeObserver(toBottom)
    observer.observe(el)
    if (el.firstElementChild) observer.observe(el.firstElementChild)
    return () => observer.disconnect()
  }, [stuck])

  useLayoutEffect(() => {
    const el = log.current
    if (!el || !hasItems) return
    const key = `agentshell.scroll.${sessionId}`
    const saved = sessionStorage.getItem(key)
    if (saved !== null) {
      sessionStorage.removeItem(key)
      const offset = z.number().nonnegative().safeParse(Number(saved))
      if (offset.success) {
        el.scrollTop = offset.data
        top.current = el.scrollTop
        setStuck(nearBottom(el))
      }
    }
    const save = () => {
      if (!nearBottom(el)) sessionStorage.setItem(key, String(el.scrollTop))
      else sessionStorage.removeItem(key)
    }
    window.addEventListener('pagehide', save)
    return () => window.removeEventListener('pagehide', save)
  }, [hasItems, sessionId])

  return (
    <div className="conversation">
      <div
        ref={log}
        className="transcript"
        role="log"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: keyboard users need to scroll the log without leaving the page.
        tabIndex={0}
        aria-live="polite"
        aria-label={t.conversation}
        onPointerDown={(event) => {
          const el = event.currentTarget
          if (event.clientX >= el.getBoundingClientRect().left + el.clientWidth) detach()
        }}
        onWheel={(event) => {
          if (event.deltaY < 0) detach()
        }}
        onTouchStart={(event) => {
          touchY.current = event.touches[0]?.clientY
        }}
        onTouchMove={(event) => {
          const next = event.touches[0]?.clientY
          if (next !== undefined && touchY.current !== undefined && next > touchY.current) detach()
          touchY.current = next
        }}
        onKeyDown={(event) => {
          if (event.key === 'End' && event.target === event.currentTarget) {
            event.preventDefault()
            setStuck(true)
          }
          if (['ArrowUp', 'PageUp', 'Home'].includes(event.key) || (event.shiftKey && event.key === ' ')) detach()
        }}
        onScroll={(event) => {
          const el = event.currentTarget
          // Layout changes can clamp scrollTop upward without any intent to leave the bottom.
          if (!stuck && el.scrollTop > top.current && nearBottom(el)) setStuck(true)
          top.current = el.scrollTop
        }}
      >
        <div className="column">
          {items.map((item) => (
            <Entry key={item.id} item={item} />
          ))}
        </div>
      </div>
      {!stuck && (
        <button
          className="jump"
          type="button"
          onClick={() => {
            setStuck(true)
            log.current?.focus({ preventScroll: true })
          }}
        >
          ↓ {t.newContent}
        </button>
      )}
    </div>
  )
}
