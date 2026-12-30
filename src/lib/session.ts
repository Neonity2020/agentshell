import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useLayoutEffect, useState } from 'react'
import {
  createdSessionSchema,
  okSchema,
  type QueuedEntry,
  sessionListSchema,
  settingsSchema,
  type WireEvent,
} from '../shared/protocol'
import { ApiError, apiFetch, errorMessage, post } from './api'
import { applyEvent, applySnapshot, initialState, revealText } from './reducer'
import { watchSession } from './stream'

const sessions = '/api/sessions'

declare global {
  interface Window {
    agentShell?: {
      platform: string
      pickFolder(): Promise<string | undefined>
      notify(kind: 'approval' | 'done' | 'error'): void
      attention(): void
      readDraft(id: string): Promise<string | undefined>
      saveDraft(id: string, text: string, expected?: string): void
    }
  }
}

export function useSettings() {
  return useQuery({
    queryKey: ['settings'],
    queryFn: ({ signal }) => apiFetch('/api/settings', settingsSchema, { signal }),
    retry: false,
    refetchOnWindowFocus: false,
  })
}

export function useSessions() {
  return useQuery({
    queryKey: ['sessions'],
    queryFn: async ({ signal }) => (await apiFetch(sessions, sessionListSchema, { signal })).sessions,
    retry: false,
  })
}

export interface Draft {
  text: string
  images: ({ id: string; file: File } | QueuedEntry['images'][number])[]
}
export const emptyDraft: Draft = { text: '', images: [] }
export type SendMode = 'steer' | 'queue'

async function encodeAttachment(image: Draft['images'][number]) {
  if ('path' in image) return image
  try {
    const bytes = new Uint8Array(await image.file.arrayBuffer())
    return { mediaType: image.file.type, dataBase64: bytes.toBase64() }
  } catch {
    throw new ApiError(400, 'bad_request', 'Could not read the image. Try attaching it again.')
  }
}

// Keep the request out of URLs, browser history and persistent storage.
let firstMessage: { id: string; draft: Draft } | undefined
const pendingSends = new Map<string, Promise<void>>()

export function useDraft(id: string) {
  const [draft, setDraft] = useState(firstMessage?.id === id ? firstMessage.draft : undefined)
  useEffect(() => {
    if (!window.agentShell) return
    if (draft) return window.agentShell.saveDraft(id, draft.text)
    // A remounted composer must not restore a message that's still being submitted.
    Promise.resolve(pendingSends.get(id))
      .then(() => window.agentShell?.readDraft(id))
      .then((text) => {
        // A late reply must not replace text typed while the draft was loading.
        if (text) setDraft((current) => current ?? { text, images: [] })
      })
      .catch(() => console.warn('Could not restore the desktop draft.'))
  }, [id, draft])
  return { draft: draft ?? emptyDraft, setDraft }
}

export async function createSession(cwd: string, draft: Draft) {
  const { session } = await post(sessions, createdSessionSchema, { cwd: cwd.trim() || undefined })
  firstMessage = { id: session.id, draft }
  return session.id
}

export function useSession(id: string) {
  const path = `${sessions}/${encodeURIComponent(id)}`
  const cache = useQueryClient()
  const [ui, setUi] = useState(initialState)
  const reveal = useCallback((count: number) => setUi((current) => revealText(current, count)), [])
  const [failure, setFailure] = useState('')
  const [toast, setToast] = useState('')
  const { draft, setDraft } = useDraft(id)
  const [sending, setSending] = useState(false)
  const [returned, setReturned] = useState<QueuedEntry[]>([])
  const [attempt, setAttempt] = useState(0)
  const [compaction, setCompaction] = useState<Extract<WireEvent, { type: 'compaction' }>>()
  useEffect(() => {
    if (!compaction) return
    const timer = setTimeout(() => setCompaction(undefined), 3000)
    return () => clearTimeout(timer)
  }, [compaction])

  // An interrupt can return a queued message over SSE before its POST clears the submitted draft.
  useLayoutEffect(() => {
    if (sending || !returned.length) return
    setDraft((current = emptyDraft) => ({
      text: [current.text, ...returned.map((entry) => entry.text)].filter(Boolean).join('\n'),
      images: [...current.images, ...returned.flatMap((entry) => entry.images)],
    }))
    setReturned([])
  }, [returned, sending, setDraft])

  const send = useCallback(
    async (message: Draft, mode: SendMode) => {
      const finished = Promise.withResolvers<void>()
      pendingSends.set(id, finished.promise)
      setSending(true)
      try {
        const images = await Promise.all(message.images.map(encodeAttachment))
        await post(`${path}/messages`, okSchema, { text: message.text, images, mode })
        // The user may have switched sessions while the POST was in flight.
        window.agentShell?.saveDraft(id, '', message.text)
        setDraft((current) => (current === message ? emptyDraft : current))
      } catch (error) {
        setToast(errorMessage(error))
      } finally {
        if (pendingSends.get(id) === finished.promise) pendingSends.delete(id)
        finished.resolve()
        setSending(false)
      }
    },
    [id, path, setDraft],
  )

  useEffect(() => {
    const controller = new AbortController()
    const signal = controller.signal
    if (attempt) setFailure('')
    watchSession({
      sessionId: id,
      signal,
      onReset(snapshot) {
        setUi(applySnapshot(snapshot))
        setCompaction(undefined)
        void cache.invalidateQueries({ queryKey: ['workspace', id] })
      },
      onStatus(connection) {
        if (signal.aborted) return
        setUi((current) => ({ ...current, connection }))
        if (connection === 'live' && firstMessage?.id === id) {
          const message = firstMessage.draft
          firstMessage = undefined
          void send(message, 'steer')
        }
      },
      onEvent(event) {
        setUi((current) => applyEvent(current, event))
        if (event.type === 'approval_request') {
          window.agentShell?.notify('approval')
          window.agentShell?.attention()
        }
        if (event.type === 'turn_end' && event.status !== 'interrupted')
          window.agentShell?.notify(event.status === 'done' ? 'done' : 'error')
        if (event.type === 'compaction') setCompaction(event)
        if (event.type === 'changes') void cache.invalidateQueries({ queryKey: ['workspace', id] })
        if (event.type === 'title' || event.type === 'turn_end' || event.type === 'deleted' || event.type === 'state')
          void cache.invalidateQueries({ queryKey: ['sessions'] })
        if (event.type === 'deleted') setFailure('This session has been deleted.')
        if (event.type === 'error') setToast(event.message)
        if (event.type === 'turn_end' && event.giveBack?.length) setReturned(event.giveBack)
      },
    }).catch((error) => {
      if (!signal.aborted) setFailure(errorMessage(error))
    })
    return () => controller.abort()
  }, [id, cache, send, attempt])

  return {
    ui,
    reveal,
    compaction,
    path,
    failure,
    toast,
    setToast,
    draft,
    setDraft,
    send,
    sending,
    reconnect: () => setAttempt((n) => n + 1),
  }
}
