import { expect, test } from 'bun:test'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { createApp } from '../../src/server/app'
import { Hub } from '../../src/server/hub'
import { SessionStore } from '../../src/server/store'
import {
  createdSessionSchema,
  projectListSchema,
  projectResponseSchema,
  sessionListSchema,
  sessionMetaSchema,
  stateResponseSchema,
} from '../../src/shared/protocol'
import { fixture } from '../agent/fixture'

function service(f: ReturnType<typeof fixture>) {
  const token = crypto.randomUUID()
  const app = createApp({
    home: f.home,
    token,
    provider: f.provider,
    version: 'test',
    extraOrigins: [],
    staticDir: null,
  })
  app.setPort(9000)
  const host = '127.0.0.1:9000'
  const request = (path: string, method = 'GET', body?: object) =>
    app.fetch(
      new Request(`http://${host}/api/${path}`, {
        method,
        headers: { host, authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    )
  return {
    request,
    projects: async () => projectListSchema.parse(await (await request('projects')).json()).projects,
    list: async (query = '') => sessionListSchema.parse(await (await request(`sessions?${query}`)).json()),
    create: async (target: object) =>
      createdSessionSchema.parse(await (await request('sessions', 'POST', target)).json()).session,
    [Symbol.asyncDispose]: () => app.close(),
  }
}

test('projects exist without threads, deduplicate real paths and retain their identity after renaming', async () => {
  using f = fixture()
  const alias = join(f.root, 'alias')
  symlinkSync(f.cwd, alias, 'dir')
  await using api = service(f)
  const add = (cwd: string, name: string) => api.request('projects', 'POST', { cwd, name })
  const responses = await Promise.all([add(f.cwd, '  Studio  '), add(alias, '  Studio  ')])
  expect(responses.map((r) => r.status).sort()).toEqual([200, 201])
  const [first, second] = await Promise.all(
    responses.map(async (r) => projectResponseSchema.parse(await r.json()).project),
  )
  expect(first).toEqual(second)
  expect(first).toMatchObject({ cwd: f.cwd, name: 'Studio' })
  const path = `projects/${first?.id}`
  const renamed = await api.request(path, 'PATCH', { name: '画室' })
  const { project } = projectResponseSchema.parse(await renamed.json())
  expect(project).toMatchObject({ cwd: f.cwd, id: first?.id, name: '画室', createdAt: first?.createdAt })
  expect(projectResponseSchema.parse(await (await add(f.cwd, 'Other')).json()).project).toEqual(project)
  expect(await api.list('limit=0&includeProjects=1')).toEqual({ sessions: [], projects: [project] })
  if (process.platform !== 'win32') expect(statSync(join(f.home, 'projects.json')).mode & 0o777).toBe(0o600)
  await using reopened = service(f)
  expect(await reopened.projects()).toEqual([project])
  const file = join(f.cwd, 'notes.txt')
  writeFileSync(file, 'keep')
  expect((await reopened.request(path, 'DELETE')).status).toBe(200)
  expect(await api.projects()).toEqual([])
  expect(readFileSync(file, 'utf8')).toBe('keep')
  expect((await api.request('sessions', 'POST', { projectId: project.id })).status).toBe(404)
  expect((await api.request(path, 'DELETE')).status).toBe(404)
  expect(f.provider.requests).toHaveLength(0)
})

test('project threads filter before pagination, archive independently and never delete project files', async () => {
  using f = fixture()
  await using api = service(f)
  const first = await api.create({ cwd: f.cwd, title: 'First' })
  const { projectId } = first
  expect(projectId).toBeString()
  const second = await api.create({ projectId, title: 'Second' })
  expect(second).toMatchObject({ cwd: f.cwd, projectId })
  const other = join(f.root, 'other', 'work')
  mkdirSync(other, { recursive: true })
  expect((await api.create({ cwd: other })).projectId).not.toEqual(projectId)
  const bot = await api.create({ bot: 'work' })
  expect(bot.projectId).toBeUndefined()
  expect((await api.request(`sessions/${bot.id}`, 'PATCH', { archived: true })).status).toBe(400)
  const filter = `projectId=${projectId}`
  expect((await api.list(`${filter}&limit=1`)).sessions).toEqual([second])
  expect((await api.list(filter)).sessions).toHaveLength(2)
  const path = `sessions/${first.id}`
  const update = await api.request(path, 'PATCH', { title: '  Edited  ', archived: true })
  const { state } = stateResponseSchema.parse(await update.json())
  expect(state).toMatchObject({ title: 'Edited', archived: true, projectId, cwd: f.cwd })
  expect((await api.list(filter)).sessions).toEqual([second])
  expect((await api.request(`${path}/messages`, 'POST', { text: 'no' })).status).toBe(409)
  expect((await api.request(`sessions/${second.id}`, 'DELETE')).status).toBe(200)
  expect((await api.request(`projects/${projectId}`, 'DELETE')).status).toBe(409)
  await using reopened = service(f)
  const archived = await reopened.list(`${filter}&archived=1`)
  expect(archived.sessions).toHaveLength(1)
  expect(archived.sessions[0]).toMatchObject({ id: first.id, projectId, archived: true, title: 'Edited' })
  expect((await api.request(path, 'PATCH', { archived: false })).status).toBe(200)
  expect((await reopened.list(filter)).sessions[0]).toMatchObject({ id: first.id, title: 'Edited', archived: false })
  expect((await api.request(path, 'DELETE')).status).toBe(200)
  expect(await api.projects()).toHaveLength(2)
  expect((await api.request(`projects/${projectId}`, 'DELETE')).status).toBe(200)
  expect(existsSync(f.cwd)).toBe(true)
  expect(f.provider.requests).toHaveLength(0)
})

test('legacy sessions, including archived ones, join one project without rewriting history on read', async () => {
  using f = fixture()
  const legacy = async (archived: boolean) => {
    const store = await SessionStore.create(f.home, { cwd: f.cwd, model: f.input.model, approvalMode: 'ask' })
    store.release()
    const path = join(store.dir, 'session.json')
    const data = JSON.stringify({ ...store.meta, projectId: undefined, archived })
    writeFileSync(path, data)
    return { id: store.meta.id, path, data }
  }
  const a = await legacy(false)
  const b = await legacy(true)
  unlinkSync(join(f.home, 'projects.json'))
  await using api = service(f)
  const projects = await api.projects()
  expect(projects).toHaveLength(1)
  const projectId = projects[0]?.id
  expect((await api.list()).sessions[0]?.projectId).toBe(projectId)
  expect((await api.list('archived=1')).sessions[0]?.projectId).toBe(projectId)
  expect(readFileSync(a.path, 'utf8')).toBe(a.data)
  const patch = await api.request(`sessions/${a.id}`, 'PATCH', { title: 'Persist' })
  expect(patch.status).toBe(200)
  expect(sessionMetaSchema.parse(JSON.parse(readFileSync(a.path, 'utf8'))).projectId).toBe(projectId)
  expect(readFileSync(b.path, 'utf8')).toBe(b.data)
  expect(readFileSync(join(f.home, 'sessions', a.id, 'journal.jsonl'), 'utf8')).toBe('')
  expect((await api.request(`projects/${projectId}`, 'DELETE')).status).toBe(409)
})

test('project validation rejects ambiguous workspaces, invalid updates, Bots and replaced directories', async () => {
  using f = fixture()
  await using api = service(f)
  const bot = await api.create({ bot: 'Notes' })
  const first = await api.create({ cwd: f.cwd })
  const { projectId } = first
  for (const body of [
    { cwd: bot.cwd },
    { cwd: join(f.home, 'bots') },
    { cwd: join(f.cwd, 'missing') },
    {},
    { cwd: f.cwd, name: ' ' },
  ])
    expect((await api.request('projects', 'POST', body)).status).toBe(400)
  for (const body of [{ projectId, bot: 'Notes' }, { projectId, cwd: f.cwd }, { projectId: '../' }])
    expect((await api.request('sessions', 'POST', body)).status).toBe(400)
  for (const body of [{ name: ' ' }, { name: 'bad\nname' }, { name: 'x'.repeat(121) }, { name: 'ok', cwd: f.root }])
    expect((await api.request(`projects/${projectId}`, 'PATCH', body)).status).toBe(400)
  for (const body of [{}, { archived: 'yes' }, { title: ' ' }, { projectId }, { cwd: f.root }])
    expect((await api.request(`sessions/${first.id}`, 'PATCH', body)).status).toBe(400)
  expect((await api.request('sessions?projectId=bad')).status).toBe(400)
  expect((await api.request('sessions?includeProjects=2')).status).toBe(400)
  expect((await api.request('projects/..%2ffile', 'DELETE')).status).toBe(400)
  const moved = join(f.root, 'moved')
  renameSync(f.cwd, moved)
  expect((await api.request('sessions', 'POST', { projectId })).status).toBe(400)
  const thread = `sessions/${first.id}`
  expect((await api.request(thread)).status).toBe(200)
  expect((await api.request(`${thread}/messages`, 'POST', { text: 'hello' })).status).toBe(409)
  symlinkSync(moved, f.cwd, 'dir')
  expect((await api.request('sessions', 'POST', { projectId })).status).toBe(409)
  const upload = { text: 'test', images: [{ mediaType: 'image/png', dataBase64: 'YWJj' }] }
  expect((await api.request(`${thread}/messages`, 'POST', upload)).status).toBe(409)
  expect(readdirSync(join(f.home, thread, 'attachments'))).toEqual([])
  expect(f.provider.requests).toHaveLength(0)
  expect(await api.projects()).toHaveLength(1)
})

test('a thread with a conflicting project ID is isolated without hiding unrelated threads', async () => {
  using f = fixture()
  const a = await SessionStore.create(f.home, { cwd: f.cwd, model: f.input.model, approvalMode: 'ask' })
  a.release()
  const b = await SessionStore.create(f.home, { cwd: f.cwd, model: f.input.model, approvalMode: 'ask' })
  b.release()
  const path = join(a.dir, 'session.json')
  const bad = JSON.stringify({ ...a.meta, projectId: crypto.randomUUID() })
  writeFileSync(path, bad)
  await using api = service(f)
  expect((await api.list()).sessions.map((s) => s.id)).toEqual([b.meta.id])
  expect((await api.request(`sessions/${a.meta.id}`)).status).toBe(409)
  expect(readFileSync(path, 'utf8')).toBe(bad)
})

test('a damaged or non-private project catalog is never overwritten', async () => {
  using f = fixture()
  await using api = service(f)
  const path = join(f.home, 'projects.json')
  const create = () => api.request('projects', 'POST', { cwd: f.cwd })
  writeFileSync(path, '{', { mode: 0o600 })
  expect((await create()).status).toBe(409)
  expect(readFileSync(path, 'utf8')).toBe('{')
  unlinkSync(path)
  const other = join(f.root, 'other.json')
  writeFileSync(other, '[]', { mode: 0o600 })
  symlinkSync(other, path)
  expect((await create()).status).toBe(409)
  expect(readFileSync(other, 'utf8')).toBe('[]')
  unlinkSync(path)
  if (process.platform !== 'win32') {
    writeFileSync(path, '[]')
    chmodSync(path, 0o644)
    expect((await create()).status).toBe(409)
    chmodSync(path, 0o600)
  }
  expect((await create()).status).toBe(201)
})

test('thread metadata broadcasts through state and cannot change during a turn', async () => {
  const gate = Promise.withResolvers<void>()
  using f = fixture([{ text: 'answer', wait: gate.promise }])
  const hub = new Hub(f.home, crypto.randomUUID(), f.provider)
  try {
    const first = await hub.create({ cwd: f.cwd, model: f.input.model })
    const thread = hub.get(first.id)
    const stream = thread.events(0)
    expect((await stream.next()).value).toMatchObject({ type: 'hello' })
    thread.updateThread({ title: 'Renamed' })
    expect((await stream.next()).value).toMatchObject({ type: 'state', state: { title: 'Renamed' } })
    await stream.return()
    thread.send('hello')
    expect(() => thread.updateThread({ archived: true })).toThrow(/busy/)
    gate.resolve()
    await thread.settled
    thread.updateThread({ archived: true })
    const another = await hub.create({ projectId: first.projectId })
    expect(hub.open(another.id).history).toEqual([])
    expect(thread.open().history.some((event) => event.type === 'user')).toBe(true)
  } finally {
    gate.resolve()
    await hub.close()
  }
})
