import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { z } from 'zod'
import {
  createdSessionSchema,
  DEFAULT_BOT,
  type Locale,
  okSchema,
  type Project,
  projectResponseSchema,
  type QueuedEntry,
  sessionListSchema,
  settingsSchema,
  stateResponseSchema,
  type ThreadUpdate,
  type WireEvent,
} from '../shared/protocol'
import { ApiError, apiFetch, errorMessage, post } from './api'
import type { Notice } from './messages'
import { applyEvent, applySnapshot, initialState, revealText } from './reducer'
import { watchSession } from './stream'

const sessions = '/api/sessions'

export type DesktopCommand = 'new-session' | 'open-folder' | 'search' | 'toggle-sidebar' | 'toggle-panel' | 'settings'

/** A verified update archive waiting in the desktop main process, or null when there is none. */
export type DesktopUpdate = { version: string } | null

declare global {
  interface Window {
    agentShell?: {
      platform: string
      onLocale(listener: (locale: Locale) => void): () => void
      setLocale(locale: Locale): void
      pickFolder(): Promise<string | undefined>
      lastFolder(): Promise<string | undefined>
      rememberFolder(folder: string): void
      onCommand(listener: (command: DesktopCommand) => void): () => void
      notify(kind: 'approval' | 'done' | 'error'): void
      attention(): void
      readDraft(id: string): Promise<string | undefined>
      saveDraft(id: string, text: string, expected?: string): void
      onUpdate(listener: (update: DesktopUpdate) => void): () => void
      installUpdate(): Promise<void>
    }
  }
}

export function useDesktopCommand(command: DesktopCommand, handler: () => void) {
  const ref = useRef(handler)
  ref.current = handler
  useEffect(() => {
    const bridge = window.agentShell
    if (!bridge) return
    return bridge.onCommand((received) => {
      if (received === command) ref.current()
    })
  }, [command])
}

export type Workspace = { bot: string; project?: never } | { project: Project; bot?: never }
let activeBot = DEFAULT_BOT
let pendingWorkspace: Workspace | undefined
const workspaceListeners = new Set<(workspace: Workspace) => void>()

export function botChoices(existing: string[] = []) {
  return { activeBot, bots: [...new Set([DEFAULT_BOT, ...existing, activeBot])] }
}

export function notifyProjectSelected(project?: Project) {
  const target = project ? { project } : { bot: activeBot }
  pendingWorkspace = workspaceListeners.size ? undefined : target
  for (const listener of workspaceListeners) listener(target)
}

export function useWorkspace() {
  const [target, setTarget] = useState<Workspace>({ bot: activeBot })
  // Apply a project selected on another route before the new composer becomes visible.
  useLayoutEffect(() => {
    const listener = (next: Workspace) => {
      setTarget(next)
      document.querySelector('textarea')?.focus()
    }
    workspaceListeners.add(listener)
    if (pendingWorkspace) {
      listener(pendingWorkspace)
      pendingWorkspace = undefined
    }
    return () => {
      workspaceListeners.delete(listener)
    }
  }, [])
  function select(next: Workspace) {
    if (next.bot) activeBot = next.bot
    setTarget(next)
  }
  return { target, select }
}

export function useSettings() {
  return useQuery({
    queryKey: ['settings'],
    queryFn: ({ signal }) => apiFetch('/api/settings', settingsSchema, { signal }),
    retry: false,
    refetchOnWindowFocus: false,
  })
}

export function useSessions(streamingId?: string) {
  return useQuery({
    queryKey: ['sessions'],
    queryFn: ({ signal }) =>
      apiFetch(`${sessions}?limit=${Number.MAX_SAFE_INTEGER}&includeProjects=1`, sessionListSchema, { signal }),
    // Only the open chat receives turn_end over SSE.
    refetchInterval: ({ state }) =>
      !state.error && state.data?.sessions.some((s) => s.busy && s.id !== streamingId) ? 3000 : false,
    retry: false,
  })
}

export function useRegisterProject() {
  const cache = useQueryClient()
  return async (cwd: string, name?: string) => {
    const { project } = await post('/api/projects', projectResponseSchema, { cwd, name })
    await cache.invalidateQueries({ queryKey: ['sessions'] })
    return project
  }
}

export function updateThread(id: string, patch: ThreadUpdate) {
  return apiFetch(`${sessions}/${id}`, stateResponseSchema, { method: 'PATCH', body: JSON.stringify(patch) })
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
    throw new ApiError(400, 'bad_request', { key: 'readImage' })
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

export async function createSession(target: Workspace, draft: Draft) {
  const { session } = await post(
    sessions,
    createdSessionSchema,
    target.project ? { projectId: target.project.id } : target,
  )
  firstMessage = { id: session.id, draft }
  return session.id
}

export function useSession(id: string) {
  const path = `${sessions}/${encodeURIComponent(id)}`
  const cache = useQueryClient()
  const [ui, setUi] = useState(initialState)
  const reveal = useCallback((count: number) => setUi((current) => revealText(current, count)), [])
  const [failure, setFailure] = useState<Notice>('')
  const [toast, setToast] = useState<Notice>('')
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
        if (snapshot.state.bot) activeBot = snapshot.state.bot
        const list = cache.getQueryData<z.infer<typeof sessionListSchema>>(['sessions'])
        const previous = list?.sessions.find((s) => s.id === id)
        if (previous && (previous.busy !== snapshot.state.busy || previous.updatedAt !== snapshot.state.updatedAt))
          void cache.invalidateQueries({ queryKey: ['sessions'] })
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
        if (
          (event.type === 'user' && !event.queued) ||
          event.type === 'turn_end' ||
          event.type === 'deleted' ||
          event.type === 'state'
        )
          void cache.invalidateQueries({ queryKey: ['sessions'] })
        if (event.type === 'deleted') setFailure({ key: 'deleted' })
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
