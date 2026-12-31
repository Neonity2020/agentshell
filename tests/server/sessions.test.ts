import { expect, test } from 'bun:test'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { createApp } from '../../src/server/app'
import { createAuth } from '../../src/server/auth'
import { IDLE_MS, watchIdle } from '../../src/server/daemon'
import type { WireEvent } from '../../src/shared/protocol'
import { fixture } from '../agent/fixture'

function serve(f: ReturnType<typeof fixture>, config: object = {}) {
  writeFileSync(join(f.home, 'config.json'), JSON.stringify({ approvalMode: 'ask', ...config }))
  const token = crypto.randomUUID()
  const app = createApp({
    home: f.home,
    provider: f.provider,
    version: 'test',
    token,
    extraOrigins: [],
    staticDir: null,
  })
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: app.fetch })
  if (!server.port) throw new Error('No listening port.')
  app.setPort(server.port)
  const base = `http://127.0.0.1:${server.port}/api`
  const request = (path: string, init: RequestInit = {}) =>
    fetch(base + path, {
      signal: AbortSignal.timeout(4500),
      ...init,
      headers: { authorization: `Bearer ${token}`, ...init.headers },
    })
  const post = (path: string, data: unknown = {}) =>
    request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) })
  async function create(title?: string) {
    const result = await post('/sessions', { cwd: f.cwd, model: f.input.model, title })
    expect(result.status).toBe(201)
    const { session } = await data(result)
    expect(session).toMatchObject({ cwd: f.cwd, busy: false, model: f.input.model, turn: 0 })
    return `/sessions/${session.id}`
  }
  async function events(path: string, after: number) {
    const response = await request(`${path}/events?after=${after}`)
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toContain('text/event-stream')
    if (!response.body) throw new Error('Missing SSE body.')
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
    let buffer = ''
    const seen: WireEvent[] = []
    async function next() {
      for (;;) {
        const end = buffer.indexOf('\n\n')
        if (end < 0) {
          const { value, done } = await reader.read()
          if (done) throw new Error('Unexpected EOF.')
          buffer += value
          continue
        }
        const frame = buffer.slice(0, end)
        buffer = buffer.slice(end + 2)
        if (frame.startsWith(':')) continue
        const [id, payload] = frame.split('\n')
        const event: WireEvent = JSON.parse(payload?.slice(6) ?? '')
        expect(id).toBe(`id: ${event.seq}`)
        seen.push(event)
        return event
      }
    }
    async function until(type: WireEvent['type']) {
      for (;;) {
        const event = await next()
        if (event.type === type) return event
      }
    }
    return { next, until, seen, close: () => reader.cancel() }
  }
  return {
    base,
    active: () => server.pendingRequests > 0 || app.busy(),
    request,
    put: (patch: unknown) =>
      request('/settings', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(patch),
      }),
    post,
    create,
    events,
    token,
    async [Symbol.asyncDispose]() {
      await server.stop(true)
      await app.close()
    },
  }
}

async function data(response: Response) {
  return JSON.parse(await response.text())
}

test('idle shutdown waits for SSE disconnect and for work that outlives its page', async () => {
  const gate = Promise.withResolvers<void>()
  using f = fixture([{ text: 'Done.', wait: gate.promise }])
  await using api = serve(f)
  const path = await api.create()
  const stream = await api.events(path, 0)
  await stream.next()
  expect(IDLE_MS).toBe(1_800_000)
  let stopped = false
  const activity = watchIdle(
    api.active,
    () => {
      stopped = true
    },
    40,
  )
  try {
    await Bun.sleep(120)
    expect(stopped).toBe(false)
    expect((await api.post(`${path}/messages`, { text: 'Finish this.' })).status).toBe(202)
    await stream.until('text')
    await stream.close()
    await Bun.sleep(120)
    expect(stopped).toBe(false)
    gate.resolve()
    for (let i = 0; i < 100 && api.active(); i++) await Bun.sleep(10)
    expect(api.active()).toBe(false)
    activity()
    expect(stopped).toBe(false)
    for (let i = 0; i < 100 && !stopped; i++) await Bun.sleep(10)
    expect(stopped).toBe(true)
    expect((await data(await api.request(path))).state.turn).toBe(1)
  } finally {
    gate.resolve()
  }
})

test('loopback HTTP enforces the gateway, JSON schemas, URL parameters and message size bounds', async () => {
  using f = fixture()
  await using api = serve(f)
  expect(await data(await fetch(`${api.base}/ping`))).toEqual({ ok: true, version: 'test' })
  expect((await fetch(`${api.base}/sessions`)).status).toBe(401)
  expect((await api.request('/ping', { headers: { host: 'invalid.example:1234' } })).status).toBe(403)
  expect(
    (await api.request('/sessions', { method: 'POST', headers: { origin: 'https://invalid.example' } })).status,
  ).toBe(403)
  expect((await api.request('/sessions', { method: 'POST', body: '{}' })).status).toBe(400)
  expect(
    (await api.request('/sessions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{' }))
      .status,
  ).toBe(400)
  expect((await api.post('/sessions', { cwd: join(f.cwd, 'missing') })).status).toBe(400)
  expect((await api.post('/sessions', { model: { id: 'oops' } })).status).toBe(400)
  expect((await api.request('/sessions/..%2ffile')).status).toBe(400)
  expect((await api.request('/sessions/%ff')).status).toBe(400)
  expect((await api.request('/sessions/missing')).status).toBe(404)
  expect((await api.request('/sessions?limit=-1')).status).toBe(400)
  expect((await api.request('/sessions?archived=2')).status).toBe(400)
  const path = await api.create()
  for (const query of [
    '',
    '?after=',
    '?after=-1',
    '?after=0.5',
    '?after=1e3',
    '?after=1&after=2',
    '?after=9007199254740992',
  ]) {
    expect((await api.request(`${path}/events${query}`)).status).toBe(400)
  }
  for (const message of [
    {},
    { text: ' ' },
    { text: 'ok', mode: 'wrong' },
    { text: '', images: [{ path: '../a.png', mediaType: 'image/png' }] },
    { text: '', images: [{ dataBase64: '!', mediaType: 'image/png' }] },
    { text: 'x'.repeat(1024 * 1024) },
  ]) {
    expect((await api.post(`${path}/messages`, message)).status).toBe(400)
  }
  expect((await api.post(`${path}/messages`, { text: 'x'.repeat(10 * 1024 * 1024) })).status).toBe(413)
  expect(f.provider.requests).toHaveLength(0)
})

test('create → open → hello → message → resume → replay → trash with a final deleted event', async () => {
  const gate = Promise.withResolvers<void>()
  using f = fixture([
    {
      text: '你好',
      reasoning: 'plan',
      usage: { inputTokens: 9, outputTokens: 4, cachedTokens: 2 },
      wait: gate.promise,
    },
  ])
  await using api = serve(f)
  const path = await api.create('Keep this title')
  const open = await data(await api.request(`${path}?history=recent`))
  expect(open).toMatchObject({
    seq: 0,
    history: [],
    state: { title: 'Keep this title', busy: false, phase: 'idle', undoAvailable: true },
  })
  const first = await api.events(path, open.seq)
  expect(await first.next()).toMatchObject({ type: 'hello', seq: 0, resumed: false, snapshot: open })
  const accepted = await api.post(`${path}/messages`, { text: 'hello' })
  expect(accepted.status).toBe(202)
  expect(await data(accepted)).toEqual({ ok: true, queued: false })
  const cursor = await first.until('user')
  await first.until('text')
  await first.close()
  const busy = await data(await api.request('/sessions?limit=1&archived=0'))
  expect(busy.sessions).toMatchObject([{ id: open.state.id, busy: true }])
  const partial = await data(await api.request(path))
  expect(partial.history.at(-1)).toMatchObject({ type: 'text', delta: '你好' })
  const reconnect = await api.events(path, cursor.seq)
  expect(await reconnect.next()).toMatchObject({ type: 'hello', seq: partial.seq, resumed: true })
  gate.resolve()
  expect(await reconnect.until('turn_end')).toMatchObject({
    status: 'done',
    usage: { inputTokens: 9, outputTokens: 4 },
  })
  const events = reconnect.seen.slice(1)
  expect(events.map((e) => e.seq)).toEqual(events.map((_, i) => cursor.seq + 1 + i))
  expect(events.map((e) => e.type)).toContain('model_call')
  expect(events.filter((e) => e.type === 'text')).toHaveLength(1)
  const completed = await data(await api.request(path))
  expect(completed).toMatchObject({
    seq: events.at(-1)?.seq,
    state: { title: 'Keep this title', busy: false, turn: 1, context: { usedTokens: 13 }, usage: { cachedTokens: 2 } },
  })
  expect(completed.history.map((e: WireEvent) => e.type)).toEqual([
    'user',
    'reasoning',
    'text',
    'context',
    'changes',
    'turn_end',
  ])
  const reset = await api.events(path, completed.seq + 1)
  expect(await reset.next()).toMatchObject({ type: 'hello', seq: completed.seq, resumed: false, snapshot: completed })
  await reset.close()
  expect((await api.request(path, { method: 'DELETE' })).status).toBe(200)
  expect(await reconnect.next()).toMatchObject({ type: 'deleted', seq: completed.seq + 1 })
  expect((await api.request(path)).status).toBe(404)
  expect(existsSync(join(f.home, 'trash', open.state.id, 'transcript.json'))).toBe(true)
  expect(await data(await api.request('/sessions'))).toEqual({ sessions: [] })
})

test('approval, remembered tools, queue removal, changes, literal diff paths and undo', async () => {
  const tool = (path: string) => ({ name: 'write', input: { path, content: 'hello\n' } })
  using f = fixture([{ toolCalls: [tool('a[1]'), tool('b')] }, { text: 'done' }])
  await using api = serve(f)
  const path = await api.create()
  const stream = await api.events(path, 0)
  await stream.next()
  await api.post(`${path}/messages`, { text: 'write' })
  expect(await stream.until('approval_request')).toMatchObject({ name: 'write', callId: 'call-1' })
  expect((await api.post(`${path}/undo`)).status).toBe(409)
  expect((await api.post(`${path}/approvals/unknown`, { decision: 'allow' })).status).toBe(404)
  const message = await data(await api.post(`${path}/messages`, { text: 'later', mode: 'queue' }))
  expect(message.queued).toBe(true)
  const current = await data(await api.request(path))
  expect(current.state).toMatchObject({
    phase: 'awaiting_approval',
    pendingApproval: { callId: 'call-1' },
    followups: [{ text: 'later' }],
  })
  const remove = `${path}/queue/${message.queueId}/remove`
  expect(await data(await api.post(remove))).toMatchObject({ state: { followups: [] } })
  expect((await api.post(remove)).status).toBe(404)
  expect(await stream.until('unqueued')).toMatchObject({ queueId: message.queueId })
  expect((await api.post(`${path}/approvals/call-1`, { decision: 'allow', remember: true })).status).toBe(200)
  expect(await stream.until('turn_end')).toMatchObject({ status: 'done', commands: 2, failures: 0 })
  expect(stream.seen.filter((e) => e.type === 'approval_request')).toHaveLength(1)
  expect((await data(await api.request(`${path}/changes`))).files).toMatchObject([
    { path: 'a[1]', status: 'added', additions: 1 },
    { path: 'b', status: 'added', additions: 1 },
  ])
  const diff = await api.request(`${path}/diff?path=a%5B1%5D`)
  expect(await diff.text()).toContain('+hello')
  expect((await api.request(`${path}/diff?path=missing`)).status).toBe(404)
  expect(await data(await api.post(`${path}/undo`))).toEqual({ restored: [], removed: ['a[1]', 'b'] })
  expect(await stream.until('changes')).toMatchObject({ files: [] })
  expect(existsSync(join(f.cwd, 'b'))).toBe(false)
  expect((await data(await api.request(path))).history.at(-1)).toMatchObject({ type: 'changes', files: [] })
  await stream.close()
})

test('interrupt gives back images and text in arrival order, then accepts the attachment reference', async () => {
  const wait = Promise.withResolvers<void>()
  using f = fixture([{ text: 'partial', wait: wait.promise }, { text: 'ok' }])
  await using api = serve(f)
  const path = await api.create()
  const stream = await api.events(path, 0)
  await stream.next()
  await api.post(`${path}/messages`, { text: 'start' })
  await stream.until('text')
  const image = {
    mediaType: 'image/png',
    dataBase64: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).toString('base64'),
  }
  await api.post(`${path}/messages`, { text: '', images: [image], mode: 'queue' })
  await api.post(`${path}/messages`, { text: 'steer' })
  expect((await api.post(`${path}/interrupt`)).status).toBe(202)
  expect((await api.post(`${path}/interrupt`)).status).toBe(202)
  const end = await stream.until('turn_end')
  expect(end).toMatchObject({ status: 'interrupted', giveBack: [{ text: '' }, { text: 'steer' }] })
  expect(stream.seen.filter((e) => e.type === 'returned')).toHaveLength(2)
  if (end.type !== 'turn_end') throw new Error('Missing turn_end.')
  const ref = end.giveBack?.[0]?.images[0]
  if (!ref) throw new Error('Missing image reference.')
  expect(ref.path).toMatch(/^attachments\//)
  expect((await api.post(`${path}/messages`, { text: '', images: [ref] })).status).toBe(202)
  expect(await stream.until('user')).toMatchObject({ images: 1, attachments: [ref.path] })
  expect(await stream.until('turn_end')).toMatchObject({ status: 'done' })
  expect(f.provider.requests[1]?.messages.at(-1)?.parts).toEqual([{ type: 'image', ...ref }])
  const history = (await data(await api.request(path))).history
  expect(history).toContainEqual(expect.objectContaining({ type: 'user', images: 1, attachments: [ref.path] }))
  mkdirSync(join(f.cwd, 'attachments'))
  writeFileSync(join(f.cwd, ref.path), 'workspace')
  const thumbnail = await api.request(`${path}/file?path=${ref.path}`)
  expect(thumbnail.headers.get('content-type')).toBe('image/png')
  expect(Buffer.from(await thumbnail.arrayBuffer()).toString('base64')).toBe(image.dataBase64)
  expect(await (await api.request(`${path}/file?path=./${ref.path}`)).text()).toBe('workspace')
  const other = await api.create()
  expect((await api.request(`${other}/file?path=${ref.path}`)).status).toBe(404)
  wait.resolve()
  await stream.close()
})
test('tickets only authorize the exact session file until expiry, and previews stay within their roots', async () => {
  using f = fixture()
  const html = '<script>bad()</script>'
  writeFileSync(join(f.cwd, 'page.html'), html)
  writeFileSync(join(f.cwd, 'logo.svg'), '<svg/>')
  writeFileSync(join(f.cwd, 'big.txt'), Buffer.alloc(2 * 1024 * 1024 + 1))
  writeFileSync(join(f.cwd, 'big.png'), Buffer.alloc(4 * 1024 * 1024 + 1))
  // Use a real system file outside the temp root so the escape target exists on Windows too.
  const outsideFile =
    process.platform === 'win32' ? join(process.env.SystemRoot ?? 'C:\\Windows', 'win.ini') : '/etc/hosts'
  symlinkSync(outsideFile, join(f.cwd, 'outside'))
  await using api = serve(f)
  const path = await api.create()
  const id = path.split('/').at(-1)
  const scope = `session:${id}:file:page.html`
  expect((await api.post(`${path}/tickets`, { scope: 'session:other:file:page.html' })).status).toBe(400)
  const before = Date.now()
  const { ticket, expiresAt } = await data(await api.post(`${path}/tickets`, { scope }))
  expect(expiresAt).toBeGreaterThanOrEqual(before + 300_000)
  const preview = await fetch(`${api.base}${path}/file?path=page.html&ticket=${ticket}`)
  expect(preview.headers.get('content-type')).toBe('text/plain; charset=utf-8')
  expect(preview.headers.get('x-content-type-options')).toBe('nosniff')
  expect(await preview.text()).toBe(html)
  expect((await api.request(`${path}/file?path=logo.svg`)).headers.get('content-type')).toContain('text/plain')
  for (const uri of ['/file?path=logo.svg&ticket=', '/events?after=0&ticket=', '?ticket=']) {
    expect((await fetch(api.base + path + uri + ticket)).status).toBe(401)
  }
  const auth = createAuth({ token: api.token, extraOrigins: [] })
  const now = Date.now
  let stale: string
  try {
    Date.now = () => before - 301000
    stale = auth.issue(scope).ticket
  } finally {
    Date.now = now
  }
  expect((await fetch(`${api.base}${path}/file?path=page.html&ticket=${stale}`)).status).toBe(401)
  expect((await api.request(`${path}/file?path=missing`)).status).toBe(404)
  for (const name of ['big.png', 'big.txt']) expect((await api.request(`${path}/file?path=${name}`)).status).toBe(413)
  writeFileSync(join(f.home, 'server.json'), '{}')
  for (const file of [outsideFile, 'outside', join(f.home, 'server.json')]) {
    expect((await api.request(`${path}/file?path=${encodeURIComponent(file)}`)).status).toBe(403)
  }
  expect(
    (await api.request(`${path}/file?path=${encodeURIComponent(join(f.home, path, 'transcript.json'))}`)).status,
  ).toBe(200)
  expect(readFileSync(join(f.home, path, 'journal.jsonl'), 'utf8')).toBe('')
})

test('replaced history returns a JSON 409 before opening a stream', async () => {
  using f = fixture()
  await using api = serve(f)
  const path = await api.create()
  const file = join(f.home, path, 'journal.jsonl')
  renameSync(file, `${file}.saved`)
  writeFileSync(file, '')
  const response = await api.request(`${path}/events?after=0`)
  expect(response.status).toBe(409)
  expect(await data(response)).toMatchObject({ error: { code: 'history_changed' } })
  expect(await data(await api.request(path))).toMatchObject({ seq: 0, history: [] })
  renameSync(`${file}.saved`, file)
  expect((await api.request(path)).status).toBe(409)
  expect((await api.request(path)).status).toBe(200)
})

test('a second server opens read-only while locked and lazily resumes the persisted turn after shutdown', async () => {
  using f = fixture([{ text: 'first', usage: { inputTokens: 3, outputTokens: 2 } }, { text: 'second' }])
  await using second = serve(f)
  let path: string
  let seq: number
  {
    await using first = serve(f)
    path = await first.create()
    const stream = await first.events(path, 0)
    await stream.next()
    await first.post(`${path}/messages`, { text: 'original' })
    seq = (await stream.until('turn_end')).seq
    await stream.close()
    expect(await data(await second.request(path))).toMatchObject({ seq, state: { title: 'original', turn: 1 } })
    const rejected = await second.post(`${path}/messages`, { text: 'blocked' })
    expect(rejected.status).toBe(409)
    expect(await data(rejected)).toMatchObject({ error: { code: 'session_busy' } })
  }
  const lock = join(f.home, path, '.state', 'server.lock')
  expect(existsSync(lock)).toBe(false)
  expect(await data(await second.request('/sessions'))).toMatchObject({
    sessions: [{ title: 'original', turn: 1, contextUsed: 5 }],
  })
  expect(existsSync(lock)).toBe(false)
  const stream = await second.events(path, seq)
  expect(await stream.next()).toMatchObject({
    type: 'hello',
    resumed: false,
    seq,
    snapshot: { seq, state: { usage: { inputTokens: 3 } } },
  })
  expect(existsSync(lock)).toBe(true)
  await second.post(`${path}/messages`, { text: 'next' })
  expect((await stream.until('turn_end')).seq).toBeGreaterThan(seq)
  expect(f.provider.requests[1]?.messages[1]?.parts).toEqual([{ type: 'text', text: 'first' }])
  await stream.close()
})

test('deny never grants future tool permission, delete stops a live approval before moving to trash', async () => {
  using f = fixture([
    {
      toolCalls: [
        { name: 'write', input: { path: 'a', content: 'a' } },
        { name: 'write', input: { path: 'b', content: 'b' } },
      ],
    },
  ])
  await using api = serve(f)
  const path = await api.create()
  const stream = await api.events(path, 0)
  await stream.next()
  await api.post(`${path}/messages`, { text: 'go' })
  await stream.until('approval_request')
  expect((await api.post(`${path}/approvals/call-1`, { decision: 'deny', remember: true })).status).toBe(200)
  expect(await stream.until('tool_end')).toMatchObject({ status: 'denied' })
  expect(await stream.until('approval_request')).toMatchObject({ callId: 'call-2' })
  expect((await api.request(path, { method: 'DELETE' })).status).toBe(200)
  expect(await stream.until('turn_end')).toMatchObject({ status: 'interrupted' })
  expect(await stream.next()).toMatchObject({ type: 'deleted' })
  expect(existsSync(join(f.cwd, 'a')) || existsSync(join(f.cwd, 'b'))).toBe(false)
})
test('invalid and symlink attachment references reject the whole message before writing uploads', async () => {
  using f = fixture()
  await using api = serve(f)
  const path = await api.create()
  const attachments = join(f.home, path, 'attachments')
  const file = join(f.cwd, 'photo.png')
  writeFileSync(file, 'image')
  symlinkSync(file, join(attachments, 'linked.png'))
  expect((await api.request(`${path}/file?path=attachments/linked.png`)).status).toBe(403)
  for (const name of ['linked.png', 'absent.png']) {
    const result = await api.post(`${path}/messages`, {
      text: '',
      images: [
        { mediaType: 'image/png', dataBase64: Buffer.from('data').toString('base64') },
        { mediaType: 'image/png', path: `attachments/${name}` },
      ],
    })
    expect(result.status).toBe(400)
  }
  expect(readdirSync(attachments)).toEqual(['linked.png'])
  expect(f.provider.requests).toHaveLength(0)
})

test('HTTP credentials and query tickets are stripped from metadata and journal', async () => {
  using f = fixture([{ text: 'done' }])
  await using api = serve(f)
  const path = await api.create()
  const stream = await api.events(path, 0)
  await stream.next()
  const { ticket } = await data(
    await api.post(`${path}/tickets`, { scope: `session:${path.split('/').at(-1)}:file:example` }),
  )
  await api.post(`${path}/messages`, { text: `${api.token} ${ticket} ?ticket=${ticket}` })
  await stream.until('turn_end')
  await stream.close()
  for (const name of ['journal.jsonl', 'session.json', '.state/meta.json']) {
    const raw = readFileSync(join(f.home, path, name), 'utf8')
    expect(raw.includes(api.token) || raw.includes(ticket)).toBe(false)
  }
})

test('settings merge defaults, preserve private configuration and reject unsafe provider fields', async () => {
  using f = fixture()
  const model = { provider: 'local', id: 'fast' }
  const providers = {
    local: { compatible: 'openai', apiKeyEnv: 'AGENTSHELL_TEST_LOCAL_KEY', baseURL: 'http://localhost:11434/v1' },
  }
  const pricing = { custom: { inputPerM: 1 } }
  const credential = crypto.randomUUID()
  writeFileSync(join(f.home, 'auth.json'), JSON.stringify({ local: credential }), { mode: 0o600 })
  await using api = serve(f, { providers, models: [model], pricing, contextWindow: { 'local/fast': 512 } })
  expect((await fetch(`${api.base}/settings`)).status).toBe(401)
  const settings = await data(await api.request('/settings'))
  expect(settings).toMatchObject({ contextWindow: 200000, compactionThreshold: 0.7, providers })
  expect(settings.models).toContainEqual(model)
  expect(settings.models).toContainEqual(f.input.model)
  expect(settings.pricing).toBeUndefined()
  expect(JSON.stringify(settings).includes(credential)).toBe(false)
  const file = join(f.home, 'config.json')
  const original = readFileSync(file, 'utf8')
  for (const invalid of [
    { contextWindow: 0 },
    { contextWindow: 5.5 },
    { compactionThreshold: 0 },
    { compactionThreshold: 1.1 },
    { defaultModel: { id: 'oops' } },
    { approvalMode: 'bad' },
    { unknown: true },
    { providers: { local: { apiKey: credential } } },
    { providers: { local: { apiKeyEnv: 'invalid name' } } },
    ...['ftp://example.org', 'https://user@example.org', 'https://example.org/?a=1', 'https://example.org/#hash'].map(
      (baseURL) => ({ providers: { local: { baseURL } } }),
    ),
  ]) {
    const response = await api.put(invalid)
    expect(response.status).toBe(400)
    expect((await response.text()).includes(credential)).toBe(false)
  }
  expect(readFileSync(file, 'utf8')).toBe(original)
  const writes = await Promise.all([
    api.put({ compactionThreshold: 0.3, compactionModel: model }),
    api.put({ contextWindow: 8192 }),
  ])
  expect(writes.map((r) => r.status)).toEqual([200, 200])
  expect(await data(await api.request('/settings'))).toMatchObject({
    compactionThreshold: 0.3,
    compactionModel: model,
    contextWindow: 8192,
  })
  expect((await data(await api.put({ compactionModel: null }))).compactionModel).toBeUndefined()
  const saved = readFileSync(file, 'utf8')
  if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600)
  expect(saved.includes(credential)).toBe(false)
  expect(JSON.parse(saved)).toEqual({
    approvalMode: 'ask',
    providers,
    models: [model],
    pricing,
    contextWindow: { 'local/fast': 512, default: 8192 },
    compactionThreshold: 0.3,
  })
})

test('settings apply to new sessions, switching idle models persists and broadcasts the new window', async () => {
  const gate = Promise.withResolvers<void>()
  using f = fixture([{ text: 'busy', wait: gate.promise }])
  const model = { provider: 'fake', id: 'small' }
  await using api = serve(f, { contextWindow: { default: 1000, 'fake/small': 512 } })
  const path = await api.create()
  const stream = await api.events(path, 0)
  await stream.next()
  await api.put({ defaultModel: model, approvalMode: 'auto', contextWindow: 2048 })
  const created = await data(await api.post('/sessions', { cwd: f.cwd }))
  expect(created.session).toMatchObject({ model, contextWindow: 512 })
  expect((await data(await api.request(`/sessions/${created.session.id}`))).state.approvalMode).toBe('auto')
  expect((await data(await api.request(path))).state).toMatchObject({ model: f.input.model, approvalMode: 'ask' })
  await api.post(`${path}/messages`, { text: 'hello' })
  await stream.until('text')
  expect((await data(await api.request(path))).state.context.windowTokens).toBe(2048)
  expect((await api.post(`${path}/model`, { model })).status).toBe(409)
  gate.resolve()
  await stream.until('turn_end')
  expect((await api.post(`${path}/model`, { model: { provider: 'fake', id: ' ' } })).status).toBe(400)
  const { state } = await data(await api.post(`${path}/model`, { model }))
  expect(state).toMatchObject({ model, approvalMode: 'ask', context: { windowTokens: 512 } })
  expect(await stream.next()).toMatchObject({ type: 'state', state })
  expect(JSON.parse(readFileSync(join(f.home, path, 'session.json'), 'utf8')).model).toEqual(model)
  await stream.close()
})

test('credentials endpoint writes auth.json privately without echoing keys and keeps PUT read-only', async () => {
  using f = fixture()
  const originalKey = process.env.DEEPSEEK_API_KEY
  delete process.env.DEEPSEEK_API_KEY
  await using api = serve(f)
  const secret = `sk-${crypto.randomUUID()}`
  const authPath = join(f.home, 'auth.json')
  try {
    expect(
      (
        await fetch(`${api.base}/settings/credentials`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ provider: 'deepseek', apiKey: secret }),
        })
      ).status,
    ).toBe(401)
    expect((await api.put({ credentials: { deepseek: 'file' } })).status).toBe(400)
    expect((await api.post('/settings/credentials', { provider: 'deepseek', apiKey: '   ' })).status).toBe(400)

    const savedRes = await api.post('/settings/credentials', { provider: 'deepseek', apiKey: secret })
    expect(savedRes.status).toBe(200)
    const savedText = await savedRes.text()
    expect(savedText).not.toContain(secret)
    const saved = JSON.parse(savedText)
    expect(saved.credentials.deepseek).toBe('file')
    if (process.platform !== 'win32') expect(statSync(authPath).mode & 0o777).toBe(0o600)
    expect(JSON.parse(readFileSync(authPath, 'utf8'))).toEqual({ deepseek: secret })

    const clearedRes = await api.post('/settings/credentials', { provider: 'deepseek', apiKey: null })
    expect(clearedRes.status).toBe(200)
    expect((await data(clearedRes)).credentials.deepseek).toBeUndefined()
    expect(JSON.parse(readFileSync(authPath, 'utf8'))).toEqual({})
  } finally {
    if (originalKey === undefined) delete process.env.DEEPSEEK_API_KEY
    else process.env.DEEPSEEK_API_KEY = originalKey
  }
})
