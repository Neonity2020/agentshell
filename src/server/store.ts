import { randomBytes } from 'node:crypto'
import { appendFileSync } from 'node:fs'
import { mkdir, readFile, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { type JournalFields, type Message, type SessionMeta, transcriptSchema } from '../shared/protocol'
import { createRedactor } from './auth'
import { writeFileAtomic } from './fs'

function sessionId(now: Date) {
  const two = (n: number) => String(n).padStart(2, '0')
  const date = `${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}`
  const time = [now.getHours(), now.getMinutes(), now.getSeconds()].map(two).join('')
  return `${date}-${time}-${randomBytes(3).toString('hex')}`
}

export class SessionStore {
  readonly transcript: Message[] = []
  private saved = '[]'
  private savedCount = 0
  private constructor(
    readonly home: string,
    readonly dir: string,
    readonly meta: SessionMeta,
    private readonly redact: (value: string) => string,
  ) {}

  static async create(
    home: string,
    options: Pick<SessionMeta, 'cwd' | 'model' | 'approvalMode'>,
    redact = createRedactor(),
  ) {
    const now = new Date()
    const id = sessionId(now)
    const cwd = await realpath(options.cwd)
    const dir = join(home, 'sessions', id)
    await mkdir(join(home, 'sessions'), { recursive: true, mode: 0o700 })
    await mkdir(dir, { mode: 0o700 })
    const store = new SessionStore(
      home,
      dir,
      {
        ...options,
        id,
        cwd,
        title: '',
        createdAt: now.getTime(),
        updatedAt: now.getTime(),
      },
      redact,
    )
    await Promise.all([
      mkdir(join(dir, 'outputs'), { mode: 0o700 }),
      mkdir(join(dir, 'attachments'), { mode: 0o700 }),
      writeFileAtomic(join(dir, 'transcript.json'), '[]'),
      writeFileAtomic(join(dir, 'session.json'), JSON.stringify(store.meta)),
      writeFileAtomic(join(dir, 'journal.jsonl'), ''),
    ])
    return store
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
    await this.reload()
    const data = JSON.stringify(transcriptSchema.parse(this.transcript))
    if (data === this.saved) return
    await writeFileAtomic(join(this.dir, '.state', 'transcript.json'), this.saved)
    await writeFileAtomic(join(this.dir, 'transcript.json'), data)
    this.saved = data
    this.savedCount = this.transcript.length
  }

  append<K extends keyof JournalFields>(turn: number, ts: number, kind: K, fields: JournalFields[K]) {
    const record = { ts, turn, kind, ...fields }
    const { redact } = this
    const line = `${JSON.stringify(record, function (key, value: unknown) {
      if (/^(?:token|ticket|(?:x-)?api[_-]?key|authorization)$/i.test(key)) return '[redacted]'
      if (this === record && ['kind', 'status', 'decision'].includes(key)) return value
      return typeof value === 'string' ? redact(value) : value
    })}\n`
    if (Buffer.byteLength(line) >= 1024 * 1024) throw new Error('Session record exceeds the journal size limit.')
    appendFileSync(join(this.dir, 'journal.jsonl'), line, { mode: 0o600 })
  }

  async saveState(state: { turn: number; seq: number; status: string; lastContextTokens: number; lastError?: string }) {
    this.meta.updatedAt = Date.now()
    await writeFileAtomic(join(this.dir, 'session.json'), JSON.stringify(this.meta))
    await writeFileAtomic(join(this.dir, '.state', 'meta.json'), JSON.stringify({ ...state, totalCostUsd: 0 }))
  }
}
