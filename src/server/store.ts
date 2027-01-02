import { randomBytes } from 'node:crypto'
import {
  appendFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  type Stats,
  unlinkSync,
} from 'node:fs'
import { mkdir, readFile, realpath, rm, stat } from 'node:fs/promises'
import { dirname, isAbsolute, join, sep } from 'node:path'
import { z } from 'zod'
import { addUsage, closeOpenToolCalls } from '../agent/loop'
import {
  botNameSchema,
  DEFAULT_BOT,
  type JournalFields,
  type JournalRecord,
  journalSchema,
  type LoopEvent,
  type Message,
  type ModelRef,
  messageSchema,
  type SessionMeta,
  type SessionState,
  type SessionSummary,
  sessionIdSchema,
  sessionMetaSchema,
  type ThreadUpdate,
  transcriptSchema,
  turnStatus,
  type Usage,
} from '../shared/protocol'
import { createRedactor } from './auth'
import { acquireLock, lockBusy, releaseLock, writeFileAtomic, writeJsonAtomicSync } from './fs'
import { ApiError } from './http'
import { getProject, linkProjects, projectDirMatches, readProjects, registerProject, withProjects } from './projects'

function sessionId(now: Date) {
  const two = (n: number) => String(n).padStart(2, '0')
  const date = `${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}`
  const time = [now.getHours(), now.getMinutes(), now.getSeconds()].map(two).join('')
  return `${date}-${time}-${randomBytes(3).toString('hex')}`
}

const metadata = z.object({
  turn: z.int().nonnegative(),
  seq: z.int().nonnegative(),
  status: z.union([turnStatus, z.literal('running')]),
  lastContextTokens: z.number(),
  totalCostUsd: z.number().default(0),
  lastError: z.string().optional(),
  compactionFailed: z.boolean().optional(),
  usage: z
    .object({ inputTokens: z.number(), outputTokens: z.number(), cachedTokens: z.number(), costUsd: z.number() })
    .optional(),
})
export type StoredState = z.infer<typeof metadata>
const changed = () => new ApiError('history_changed', 'The session changed on disk. Reopen it.')
function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf8'))
}

export function sessionDir(home: string, id: string) {
  if (!sessionIdSchema.safeParse(id).success) {
    if (/[\\/\0]|\.\./.test(id)) throw new ApiError('bad_request', 'Invalid session ID.')
    throw new ApiError('not_found', 'Session not found.')
  }
  return join(home, 'sessions', id)
}

export function listBots(home: string) {
  const root = join(home, 'bots')
  if (!lstatSync(root, { throwIfNoEntry: false })?.isDirectory()) return []
  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && botNameSchema.safeParse(entry.name).data === entry.name)
    .map((entry) => entry.name)
    .sort()
}

export async function workspace(home: string, cwd?: string, name?: string) {
  const root = join(await realpath(home), 'bots')
  if (cwd !== undefined) {
    if (name !== undefined) throw new ApiError('bad_request', 'Choose either a bot or a project directory.')
    const path = await realpath(cwd).catch(() => null)
    if (!path || !(await stat(path)).isDirectory()) throw new ApiError('bad_request', 'Expected a working directory.')
    if (path === root || path.startsWith(root + sep)) throw new ApiError('bad_request', 'Select the bot by name.')
    const privateHome = dirname(root)
    if (path === privateHome || path.startsWith(privateHome + sep))
      throw new ApiError(
        'bad_request',
        'A project cannot live inside the AgentShell private home directory. Choose a directory outside it.',
      )
    return { cwd: path, bot: undefined }
  }
  const bot = botNameSchema.parse(name ?? DEFAULT_BOT)
  await mkdir(root, { recursive: true, mode: 0o700 })
  const directory = lstatSync(root)
  if (!directory.isDirectory()) throw new ApiError('forbidden', 'Invalid Bots directory.')
  const path = join(root, bot)
  // A first chat named "default" must not block all future chats that omit the bot name.
  if (
    bot !== DEFAULT_BOT &&
    bot.toLowerCase() === DEFAULT_BOT.toLowerCase() &&
    !existsSync(path) &&
    lstatSync(join(home, 'BOTS'), { throwIfNoEntry: false })?.ino === directory.ino
  )
    throw new ApiError('conflict', 'Use the built-in Default bot or choose a different name.')
  await mkdir(path, { recursive: true, mode: 0o700 })
  if (!lstatSync(path).isDirectory() || realpathSync(path) !== path)
    throw new ApiError('conflict', 'Bot directory unavailable. Choose an existing bot or a different name.')
  return { cwd: path, bot }
}

export function readMetadata(dir: string, id: string) {
  if (!existsSync(join(dir, 'session.json'))) throw new ApiError('not_found', 'Session not found.')
  try {
    if (!lstatSync(dir).isDirectory() || !lstatSync(join(dir, '.state')).isDirectory()) throw changed()
    const meta = sessionMetaSchema.parse(readJson(join(dir, 'session.json')))
    if (meta.id !== id || !isAbsolute(meta.cwd) || (meta.bot && meta.projectId)) throw changed()
    if (meta.bot && meta.cwd !== join(realpathSync.native(dirname(dirname(dir))), 'bots', meta.bot)) throw changed()
    const file = join(dir, '.state', 'meta.json')
    const state = metadata.parse(
      existsSync(file) ? readJson(file) : { turn: 0, seq: 0, status: 'done', lastContextTokens: 0 },
    )
    return { meta, state }
  } catch {
    throw changed()
  }
}

export function sessionSummary(state: SessionState): SessionSummary {
  const { id, title, cwd, createdAt, updatedAt, busy, model, turn, context, usage } = state
  return {
    id,
    title,
    cwd,
    bot: state.bot,
    projectId: state.projectId,
    archived: state.archived,
    createdAt,
    updatedAt,
    busy,
    model,
    turn,
    contextUsed: context.usedTokens,
    contextWindow: context.windowTokens,
    costUsd: usage.costUsd,
  }
}

export class SessionStore {
  readonly transcript: Message[] = []
  readonly allowedTools = new Set<string>()
  private saved = '[]'
  private savedCount = 0
  private lock?: string
  private needsNewline = false
  private readonly journal: string
  private readonly lockPath: string
  private readonly identity: Stats
  private constructor(
    readonly home: string,
    readonly dir: string,
    readonly meta: SessionMeta,
    readonly redact: (value: string) => string,
    public state: StoredState,
  ) {
    this.journal = join(dir, 'journal.jsonl')
    this.lockPath = join(dir, '.state', 'server.lock')
    this.identity = lstatSync(this.journal)
    if (!this.identity.isFile()) throw changed()
  }

  static async create(
    home: string,
    options: Pick<SessionMeta, 'model' | 'approvalMode' | 'bot' | 'projectId'> & { cwd?: string; title?: string },
    redact = createRedactor(),
  ) {
    const now = new Date()
    const id = sessionId(now)
    const dir = sessionDir(home, id)
    await mkdir(join(home, 'sessions'), { recursive: true, mode: 0o700 })
    const { projectId, cwd, bot } = options
    if (projectId && (cwd !== undefined || bot !== undefined))
      throw new ApiError('bad_request', 'Choose a single workspace.')
    const path = projectId ? getProject(readProjects(home), projectId).cwd : cwd
    const target = await workspace(home, path, bot)
    if (projectId && target.cwd !== path) throw new ApiError('conflict', 'The project directory has changed.')
    const meta: SessionMeta = {
      ...options,
      ...target,
      id,
      title: redact(options.title ?? ''),
      createdAt: now.getTime(),
      updatedAt: now.getTime(),
    }
    await mkdir(dir, { mode: 0o700 })
    let store: SessionStore | undefined
    try {
      const setup = await Promise.allSettled([
        mkdir(join(dir, 'outputs'), { mode: 0o700 }),
        mkdir(join(dir, 'attachments'), { mode: 0o700 }),
        mkdir(join(dir, '.state'), { mode: 0o700 }),
        writeFileAtomic(join(dir, 'transcript.json'), '[]'),
        writeFileAtomic(join(dir, 'journal.jsonl'), ''),
      ])
      const failed = setup.find((result) => result.status === 'rejected')
      if (failed) throw failed.reason
      store = new SessionStore(home, dir, meta, redact, {
        turn: 0,
        seq: 0,
        status: 'done',
        lastContextTokens: 0,
        totalCostUsd: 0,
      })
      store.lock = acquireLock(store.lockPath)
      const session = store
      if (meta.bot) session.saveState(session.state)
      else
        withProjects(home, (projects) => {
          const project = projectId
            ? getProject(projects, projectId)
            : registerProject(home, projects, meta.cwd).project
          if (project.cwd !== meta.cwd) throw changed()
          if (!projectDirMatches(project)) throw new ApiError('conflict', 'The project directory has changed.')
          meta.projectId = project.id
          session.saveState(session.state)
        })
      return store
    } catch (err) {
      store?.release()
      if (!existsSync(join(dir, 'session.json'))) await rm(dir, { recursive: true, force: true, maxRetries: 3 })
      throw err
    }
  }

  static load(home: string, id: string, redact = createRedactor(), readOnly = false) {
    const dir = sessionDir(home, id)
    const { meta, state } = readMetadata(dir, id)
    if (!existsSync(join(dir, 'journal.jsonl'))) throw changed()
    const store = new SessionStore(home, dir, meta, redact, state)
    if (!readOnly) store.lock = acquireLock(store.lockPath)
    try {
      if (!readOnly) {
        // The previous writer may have completed a turn between lookup and acquisition.
        const current = readMetadata(dir, id)
        Object.assign(meta, current.meta)
        Object.assign(state, current.state)
      }
      if (!meta.bot && !linkProjects(home, [meta]).sessions.length) throw changed()
      const records = store.records()
      if (!state.usage || state.status === 'running')
        state.usage = totalUsage(records, state.totalCostUsd, state.status !== 'running')
      if (readOnly) return store
      for (const r of records) {
        if (r.kind === 'approval' && r.remember && r.decision === 'allow') store.allowedTools.add(r.tool)
      }
      const data = readFileSync(join(dir, 'transcript.json'), 'utf8')
      const messages = z.array(messageSchema).parse(JSON.parse(data))
      const recovering = state.status === 'running'
      const missing = recovering
        ? closeOpenToolCalls(messages, 'interrupted', 'Tool call interrupted by a restart.')
        : []
      store.transcript.push(...transcriptSchema.parse(messages))
      store.saved = missing.length ? JSON.stringify(messages) : data
      store.savedCount = messages.length
      if (recovering) {
        const { turn } = state
        const current = records.filter((r) => r.turn === turn)
        const end = current.find((r) => r.kind === 'turn_end')
        if (missing.length) store.replace('transcript.json', messages)
        const pending = new Map(missing.map((r) => [r.callId, r.name]))
        const usage: Usage = { inputTokens: 0, outputTokens: 0 }
        let turnCost = 0
        // Call IDs may be reused after a completed step, and meta.json only advances at turn boundaries.
        for (const r of current) {
          if (r.kind === 'tool_call') pending.set(r.callId, r.tool)
          if (r.kind === 'tool_result') pending.delete(r.callId)
          if (r.kind === 'compaction') state.lastContextTokens = r.afterTokens
          if (r.kind === 'error' && r.code === 'compaction_failed') state.compactionFailed = true
          if (r.kind === 'model_call') {
            turnCost += r.costUsd ?? 0
            if (r.status === 'ok') {
              if (!r.purpose) state.lastContextTokens = r.usedTokens ?? r.inputTokens + r.outputTokens
              addUsage(usage, r)
            }
          }
        }
        if (state.usage) {
          state.usage.costUsd += turnCost
          state.totalCostUsd = state.usage.costUsd
        }
        if (!end) {
          const at = Date.now()
          const results = current.filter((r) => r.kind === 'tool_result')
          if (state.usage) addUsage(state.usage, usage)
          for (const [callId, tool] of pending)
            store.append(turn, at, 'tool_result', {
              callId,
              tool,
              status: 'interrupted',
              isError: true,
              durationMs: 0,
              output: 'Tool call interrupted by a restart.',
            })
          store.append(turn, at, 'interrupt', {})
          store.append(turn, at, 'turn_end', {
            status: 'interrupted',
            durationMs: 0,
            usage,
            commands: results.length + pending.size,
            failures: results.filter((r) => r.isError).length + pending.size,
          })
        }
        store.saveState({ ...state, status: end?.status ?? 'interrupted', lastError: end?.error })
      }
      return store
    } catch (err) {
      store.release()
      if (err instanceof ApiError) throw err
      throw changed()
    }
  }

  check(writer = false) {
    if (writer || this.lock) this.requireWriter()
    try {
      const current = lstatSync(this.journal)
      if (this.meta.bot && (!lstatSync(this.meta.cwd).isDirectory() || realpathSync(this.meta.cwd) !== this.meta.cwd))
        throw changed()
      if (
        current.ino !== this.identity.ino ||
        current.dev !== this.identity.dev ||
        !existsSync(join(this.dir, 'session.json'))
      )
        throw changed()
    } catch {
      throw changed()
    }
  }

  private requireWriter() {
    if (!this.lock) throw lockBusy()
    if (!existsSync(this.lockPath) || readFileSync(this.lockPath, 'utf8') !== this.lock) throw changed()
  }

  release() {
    if (this.lock) releaseLock(this.lockPath, this.lock)
    this.lock = undefined
  }

  trash() {
    this.check(true)
    const trash = join(this.home, 'trash')
    mkdirSync(trash, { recursive: true, mode: 0o700 })
    const dest = join(trash, this.meta.id)
    if (existsSync(dest)) throw new ApiError('conflict', 'A trashed session already has that ID.')
    renameSync(this.dir, dest)
    this.lock = undefined
    unlinkSync(join(dest, '.state', 'server.lock'))
  }

  records(): JournalRecord[] {
    this.check()
    const data = readFileSync(this.journal, 'utf8')
    this.needsNewline = !!data && !data.endsWith('\n')
    const records: JournalRecord[] = []
    for (const line of data.split('\n')) {
      if (!line) continue
      try {
        records.push(journalSchema.parse(JSON.parse(line)))
      } catch {
        console.warn('[agentshell] Skipping an incomplete journal record.')
      }
    }
    this.check()
    return records
  }

  rollback() {
    this.transcript.splice(0, this.transcript.length, ...transcriptSchema.parse(JSON.parse(this.saved)))
  }

  async reload() {
    const data = await readFile(join(this.dir, 'transcript.json'), 'utf8')
    if (data === this.saved) return
    let parsed: Message[]
    try {
      parsed = transcriptSchema.parse(JSON.parse(data))
    } catch {
      throw new Error('Invalid transcript.json. Fix it before continuing.')
    }
    // Preserve the current unsaved step if a tool edited the earlier history.
    this.transcript.splice(0, this.savedCount, ...parsed)
    this.saved = data
    this.savedCount = parsed.length
  }

  async persist() {
    this.check(true)
    await this.reload()
    const data = JSON.stringify(transcriptSchema.parse(this.transcript))
    if (data === this.saved) return
    await writeFileAtomic(join(this.dir, '.state', 'transcript.json'), this.saved)
    await writeFileAtomic(join(this.dir, 'transcript.json'), data)
    this.saved = data
    this.savedCount = this.transcript.length
  }

  checkThreadError() {
    const { projectId, archived, cwd } = this.meta
    if (!projectId) return null
    if (archived) return 'Restore this thread before sending a message.'
    const project = readProjects(this.home).find((p) => p.id === projectId && p.cwd === cwd)
    if (!project || !projectDirMatches(project)) return 'The project directory is missing or has changed.'
    return null
  }

  checkThread() {
    const error = this.checkThreadError()
    if (error) throw new ApiError('conflict', error)
  }

  verifyProject() {
    if (this.meta.bot) return
    const { projectId, cwd } = this.meta
    const project = readProjects(this.home).find((p) => p.id === projectId)
    if (!project || project.cwd !== cwd) throw changed()
  }

  validateMessage(text: string, images: string[]) {
    this.checkThread()
    // Include the longest envelope the queued entry can acquire before it is delivered.
    this.line(Number.MAX_SAFE_INTEGER, Date.now(), 'user', { text, images, queued: false, queueId: '0'.repeat(36) })
  }

  private line<K extends keyof JournalFields>(turn: number, ts: number, kind: K, fields: JournalFields[K]) {
    const record = { ts, turn, kind, ...fields }
    const { redact } = this
    const line = `${JSON.stringify(record, function (key, value: unknown) {
      if (/^(?:token|ticket|(?:x-)?api[_-]?key|authorization)$/i.test(key)) return '[redacted]'
      if (this === record && ['kind', 'status', 'decision'].includes(key)) return value
      return typeof value === 'string' ? redact(value) : value
    })}\n`
    if (Buffer.byteLength(line) >= 1024 * 1024)
      throw new ApiError('bad_request', 'Session record exceeds the journal size limit.')
    return line
  }

  appendUser(turn: number, { at, text, queueId }: Extract<LoopEvent, { type: 'user' }>) {
    const images = this.transcript
      .at(-1)
      ?.parts.filter((p) => p.type === 'image')
      .map((p) => p.path)
    this.append(turn, at, 'user', { text, images, queued: Boolean(queueId), queueId })
    return images?.length ? images : undefined
  }

  appendToolResult(turn: number, event: Extract<LoopEvent, { type: 'tool_end' }>) {
    const { at, callId, name, output, isError, status, exitCode, durationMs = 0, outputPath } = event
    this.append(turn, at, 'tool_result', {
      callId,
      tool: name,
      output,
      isError,
      status,
      exitCode,
      durationMs,
      outputPath,
      truncated: Boolean(outputPath),
    })
  }

  append<K extends keyof JournalFields>(turn: number, ts: number, kind: K, fields: JournalFields[K]) {
    this.check(true)
    const line = this.line(turn, ts, kind, fields)
    appendFileSync(this.journal, this.needsNewline ? `\n${line}` : line, { mode: 0o600, flag: 'a' })
    this.needsNewline = false
  }

  // Metadata must be durable before a synchronous turn_end listener can start the next turn.
  replace(name: '.state/meta.json' | 'session.json' | 'transcript.json' | 'snapshots.json', value: unknown) {
    this.requireWriter()
    writeJsonAtomicSync(join(this.dir, name), value)
  }

  saveState(state: StoredState, patch?: ThreadUpdate | { model: ModelRef }) {
    if (patch && !('model' in patch)) {
      if (!this.meta.projectId) throw new ApiError('bad_request', 'Expected a project thread.')
      if (patch.title && this.redact(patch.title) !== patch.title)
        throw new ApiError('bad_request', 'Remove credentials from the thread title.')
    }
    const meta = { ...this.meta, ...patch, updatedAt: Date.now() }
    this.replace('.state/meta.json', state)
    this.replace('session.json', meta)
    Object.assign(this.meta, meta)
    this.state = state
  }
}

function totalUsage(records: JournalRecord[], costUsd: number, allowJournalCost = false): SessionState['usage'] {
  const usage = { inputTokens: 0, outputTokens: 0, cachedTokens: 0, costUsd }
  const restoreCost = allowJournalCost && costUsd === 0
  for (const r of records) {
    if (r.kind === 'model_call' && restoreCost) usage.costUsd += r.costUsd ?? 0
    if (r.kind !== 'turn_end' || !r.usage) continue
    addUsage(usage, r.usage)
  }
  return usage
}
