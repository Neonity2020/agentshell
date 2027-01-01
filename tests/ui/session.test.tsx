import { afterAll, afterEach, expect, spyOn, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { setToken } from '../../src/lib/api'
import {
  createSession,
  type DesktopCommand,
  emptyDraft,
  notifyProjectSelected,
  updateThread,
  useDesktopCommand,
  useDraft,
  useRegisterProject,
  useSession,
  useSessions,
  useSettings,
  useWorkspace,
} from '../../src/lib/session'
import type { Project, SessionSummary, WireEvent } from '../../src/shared/protocol'
import { snapshot, state, web } from '../lib/fixture'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

// The hooks under test read window.agentShell, document.activeElement and the SSE stream, none of which bun provides.
GlobalRegistrator.register({ url: 'http://127.0.0.1:7317/' })
globalThis.IS_REACT_ACT_ENVIRONMENT = true

afterAll(() => GlobalRegistrator.unregister())

afterEach(() => {
  window.agentShell = undefined
  document.body.innerHTML = ''
})

const origin = 'http://127.0.0.1:7317'
const project: Project = {
  id: '2b1d4a4e-8a1c-4e8f-9a02-8f0f3b6a1c11',
  name: 'Atlas',
  cwd: '/work/atlas',
  createdAt: 1,
  updatedAt: 2,
}
const summary: SessionSummary = snapshot.session

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const failure = (status: number, code: string, message: string) => json({ error: { code, message } }, status)

function sse(events: WireEvent[], signal?: AbortSignal | null) {
  const encoder = new TextEncoder()
  let closed = false
  const close = (controller: ReadableStreamDefaultController<Uint8Array>) => {
    if (closed) return
    closed = true
    // Unmounting cancels the reader first, and the abort listener then finds the stream already closed.
    try {
      controller.close()
    } catch {}
  }
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const event of events)
        controller.enqueue(encoder.encode(`id: ${event.seq}\ndata: ${JSON.stringify(event)}\n\n`))
      // The client keeps the connection open until it aborts, so the stream ends with the signal.
      if (signal?.aborted) close(controller)
      else signal?.addEventListener('abort', () => close(controller), { once: true })
    },
  })
  return new Response(body, { headers: { 'content-type': 'text/event-stream' } })
}

interface Recorded {
  method: string
  path: string
  search: string
  body: unknown
}

function serve(route: (request: Recorded, signal?: AbortSignal | null) => Response | Promise<Response>) {
  const requests: Recorded[] = []
  const spy = spyOn(web, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(String(input), origin)
    const request: Recorded = {
      method: (init?.method ?? 'GET').toUpperCase(),
      path: url.pathname,
      search: url.search,
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
    }
    requests.push(request)
    return route(request, init?.signal)
  })
  return { requests, restore: () => spy.mockRestore() }
}

function mount(node: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  act(() => root.render(<QueryClientProvider client={client}>{node}</QueryClientProvider>))
  return {
    client,
    async flush(rounds = 6) {
      for (let round = 0; round < rounds; round++)
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 0))
        })
    },
    unmount: () => act(() => root.unmount()),
  }
}

const turn_end = (seq: number, extra: Partial<Extract<WireEvent, { type: 'turn_end' }>> = {}) =>
  ({
    type: 'turn_end',
    seq,
    at: seq,
    status: 'done',
    usage: { inputTokens: 1, outputTokens: 2 },
    durationMs: 1,
    commands: 0,
    failures: 0,
    ...extra,
  }) as const

let sessionHook: ReturnType<typeof useSession> | undefined
let draftHook: ReturnType<typeof useDraft> | undefined
let workspaceHook: ReturnType<typeof useWorkspace> | undefined
let registerProject: ReturnType<typeof useRegisterProject> | undefined
let settingsHook: ReturnType<typeof useSettings> | undefined
let sessionsHook: ReturnType<typeof useSessions> | undefined

function SessionProbe({ id }: { id: string }) {
  sessionHook = useSession(id)
  return null
}
function DraftProbe({ id }: { id: string }) {
  draftHook = useDraft(id)
  return null
}
function WorkspaceProbe() {
  workspaceHook = useWorkspace()
  return null
}
function RegisterProbe() {
  registerProject = useRegisterProject()
  return null
}
function SettingsProbe() {
  settingsHook = useSettings()
  return null
}
function SessionsProbe() {
  sessionsHook = useSessions()
  return null
}
function CommandProbe({ command, fired }: { command: DesktopCommand; fired: string[] }) {
  useDesktopCommand(command, () => fired.push(command))
  return null
}

function bridge(options: { restored?: string; noticed?: string[]; attention?: () => void } = {}) {
  const calls = {
    saved: [] as [string, string][],
    restored: [] as string[],
    commands: new Set<(c: DesktopCommand) => void>(),
  }
  window.agentShell = {
    platform: 'darwin',
    onLocale: () => () => {},
    setLocale: () => {},
    pickFolder: async () => undefined,
    lastFolder: async () => undefined,
    rememberFolder: () => {},
    onCommand: (listener) => {
      calls.commands.add(listener)
      return () => calls.commands.delete(listener)
    },
    notify: (kind) => options.noticed?.push(kind),
    attention: () => options.attention?.(),
    readDraft: async (id) => {
      calls.restored.push(id)
      return options.restored
    },
    saveDraft: (id, text) => {
      calls.saved.push([id, text])
    },
    onUpdate: () => () => {},
    installUpdate: async () => {},
  }
  return calls
}

test('creating a chat streams its first message and folds live events into the view', async () => {
  setToken('board-token')
  const events: WireEvent[] = [
    { type: 'hello', resumed: true, seq: 5, at: 1, state },
    { type: 'user', seq: 6, at: 2, text: 'Hello', n: 1 },
    { type: 'text', seq: 7, at: 3, delta: 'Hi there' },
    { type: 'block_end', seq: 8, at: 4 },
    { type: 'compaction', seq: 9, at: 5, beforeTokens: 900, afterTokens: 300 },
    turn_end(10),
  ]
  const { requests, restore } = serve((request, signal) => {
    if (request.path === '/api/sessions' && request.method === 'POST') return json({ session: summary })
    if (request.path === `/api/sessions/${state.id}`) return json(snapshot)
    if (request.path === `/api/sessions/${state.id}/events`) return sse(events, signal)
    if (request.path === `/api/sessions/${state.id}/messages`) return json({ ok: true })
    return failure(404, 'not_found', 'No such route.')
  })
  try {
    const id = await createSession({ bot: 'Default' }, { text: 'Hello', images: [] })
    expect(id).toBe(state.id)
    expect(requests[0]?.body).toEqual({ bot: 'Default' })

    const view = mount(<SessionProbe id={id} />)
    await view.flush()

    const sent = requests.find((request) => request.path.endsWith('/messages'))
    expect(sent?.method).toBe('POST')
    expect(sent?.body).toEqual({ text: 'Hello', images: [], mode: 'steer' })
    expect(requests.some((request) => request.path.endsWith('/events') && request.search === '?after=5')).toBe(true)

    expect(sessionHook?.ui.connection).toBe('live')
    expect(sessionHook?.ui.items.length).toBeGreaterThan(0)
    expect(sessionHook?.draft).toEqual(emptyDraft)
    expect(sessionHook?.failure).toBe('')
    expect(sessionHook?.compaction?.afterTokens).toBe(300)

    view.unmount()
  } finally {
    restore()
    setToken(null)
  }
})

test('a failed send shows a toast, an interrupted turn returns queued text and the bridge hears about it', async () => {
  setToken('board-token')
  const noticed: string[] = []
  let attention = 0
  bridge({
    noticed,
    attention: () => {
      attention++
    },
  })
  const giveBack = [{ queueId: 'q1', text: 'Queued follow-up', images: [], at: 1 }]
  const events: WireEvent[] = [
    { type: 'hello', resumed: true, seq: 5, at: 1, state },
    { type: 'approval_request', seq: 6, at: 2, callId: 'c1', name: 'bash', input: { command: 'ls' } },
    { type: 'error', seq: 7, at: 3, message: 'Model failed.' },
    turn_end(8, { status: 'error' }),
    turn_end(9, { status: 'interrupted', giveBack }),
  ]
  const { restore } = serve((request, signal) => {
    if (request.path === `/api/sessions/${state.id}`) return json(snapshot)
    if (request.path === `/api/sessions/${state.id}/events`) return sse(events, signal)
    if (request.path === `/api/sessions/${state.id}/messages`) return failure(400, 'bad_request', 'Missing text.')
    return failure(404, 'not_found', 'No such route.')
  })
  try {
    const view = mount(<SessionProbe id={state.id} />)
    await view.flush()
    // The chat already exists, so the composer keeps its own draft and the failure lands in the toast.
    expect(sessionHook?.ui.connection).toBe('live')
    expect(noticed).toEqual(['approval', 'error'])
    expect(attention).toBe(1)
    expect(sessionHook?.draft.text).toBe('Queued follow-up')
    expect(sessionHook?.toast).not.toBe('')

    const send = sessionHook?.send
    await act(async () => {
      await send?.({ text: 'Retry', images: [] }, 'queue').catch(() => {})
    })
    expect(sessionHook?.toast).not.toBe('')

    view.unmount()
  } finally {
    restore()
    setToken(null)
  }
})

test('a deleted chat reports it and reconnect opens a fresh connection', async () => {
  setToken('board-token')
  let opened = 0
  const { restore } = serve((request, signal) => {
    if (request.path === `/api/sessions/${state.id}`) {
      opened++
      return json(snapshot)
    }
    if (request.path === `/api/sessions/${state.id}/events`)
      return sse(
        [
          { type: 'hello', resumed: true, seq: 5, at: 1, state },
          { type: 'deleted', seq: 6, at: 2 },
        ],
        signal,
      )
    return failure(404, 'not_found', 'No such route.')
  })
  try {
    const view = mount(<SessionProbe id={state.id} />)
    await view.flush()
    expect(sessionHook?.failure).toEqual({ key: 'deleted' })
    expect(opened).toBe(1)
    await act(async () => sessionHook?.reconnect())
    await view.flush()
    expect(opened).toBe(2)
    view.unmount()
  } finally {
    restore()
    setToken(null)
  }
})

test('workspace choice, desktop commands, drafts, projects and thread edits cross the bridge and the API', async () => {
  setToken('board-token')
  const fired: string[] = []
  const calls = bridge({ restored: 'restored from desktop' })
  document.body.innerHTML = '<textarea></textarea>'
  const { requests, restore } = serve((request) => {
    if (request.path === '/api/projects' && request.method === 'POST') return json({ project })
    if (request.path === `/api/sessions/${state.id}` && request.method === 'PATCH') return json({ state })
    if (request.path === '/api/settings')
      return json({
        defaultModel: state.model,
        models: [],
        approvalMode: 'ask',
        contextWindow: 200000,
        compactionThreshold: 0.8,
        providers: {},
      })
    if (request.path === '/api/sessions') return json({ sessions: [summary] })
    return failure(404, 'not_found', 'No such route.')
  })
  try {
    notifyProjectSelected(project)
    const view = mount(
      <>
        <WorkspaceProbe />
        <DraftProbe id={state.id} />
        <RegisterProbe />
        <SettingsProbe />
        <SessionsProbe />
        <CommandProbe command="search" fired={fired} />
      </>,
    )
    await view.flush()

    expect(workspaceHook?.target).toEqual({ project })
    act(() => workspaceHook?.select({ bot: 'Scribe' }))
    expect(workspaceHook?.target).toEqual({ bot: 'Scribe' })
    act(() => notifyProjectSelected(project))
    await view.flush()
    expect(workspaceHook?.target).toEqual({ project })
    expect(document.activeElement).toBe(document.querySelector('textarea'))

    expect(calls.restored).toEqual([state.id])
    expect(draftHook?.draft.text).toBe('restored from desktop')
    act(() => draftHook?.setDraft({ text: 'typed here', images: [] }))
    await view.flush()
    expect(calls.saved.at(-1)).toEqual([state.id, 'typed here'])

    for (const listener of calls.commands) listener('search')
    expect(fired).toEqual(['search'])

    const created = await act(async () => registerProject?.('/work/atlas', 'Atlas'))
    expect(created).toEqual(project)
    expect(requests.find((request) => request.path === '/api/projects')?.body).toEqual({
      cwd: '/work/atlas',
      name: 'Atlas',
    })

    const patched = await updateThread(state.id, { title: 'Renamed' })
    expect(patched.state.id).toBe(state.id)
    expect(requests.find((request) => request.method === 'PATCH')?.body).toEqual({ title: 'Renamed' })

    expect(settingsHook?.data?.contextWindow).toBe(200000)
    expect(sessionsHook?.data?.sessions.map((session) => session.id)).toEqual([state.id])

    view.unmount()
  } finally {
    restore()
    setToken(null)
  }
})
