import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import type { z } from 'zod'
import { createProvider } from '../agent/provider'
import type { Provider } from '../agent/types'
import {
  type createSessionSchema,
  type listSessionsSchema,
  type SessionSummary,
  sessionIdSchema,
} from '../shared/protocol'
import { createRedactor } from './auth'
import { agentSettings, contextWindowFor } from './config'
import { SessionController, sessionSummary } from './controller'
import { ApiError } from './http'
import { readMetadata, SessionStore } from './store'

export class Hub {
  private readonly sessions = new Map<string, SessionController>()
  private readonly config
  private readonly redact: (text: string) => string

  constructor(
    readonly home: string,
    token: string,
    private readonly provider?: Provider,
  ) {
    this.config = agentSettings(home)
    const redact = createRedactor(...Object.values(this.config.providers ?? {}).flatMap((p) => p.apiKeyEnv ?? []))
    this.redact = (text) => redact(text.replaceAll(token, '[redacted]'))
  }

  private controller(store: SessionStore) {
    const { model } = store.meta
    const { providers } = this.config
    // Reading an old conversation must work before any provider credentials are configured.
    const provider =
      this.provider ??
      ({
        id: model.provider,
        listModels: () => [model],
        stream: (req) => createProvider({ model, sessionDir: store.dir, providers }).stream(req),
      } satisfies Provider)
    try {
      return new SessionController(store, { provider, contextWindow: contextWindowFor(this.config, model) })
    } catch {
      store.release()
      throw new ApiError('history_changed', 'Could not load session metadata.')
    }
  }

  list({ limit, archived }: z.infer<typeof listSessionsSchema>) {
    const dir = join(this.home, 'sessions')
    const sessions: SessionSummary[] = []
    if (!existsSync(dir)) return sessions
    for (const id of readdirSync(dir)) {
      if (!sessionIdSchema.safeParse(id).success) continue
      const session = this.sessions.get(id)
      if (session) {
        if (!!session.store.meta.archived === (archived === '1')) sessions.push(sessionSummary(session.state()))
        continue
      }
      try {
        const { meta, state } = readMetadata(join(dir, id), id)
        if (!!meta.archived !== (archived === '1')) continue
        const { title, cwd, model, createdAt, updatedAt } = meta
        sessions.push({
          id,
          title,
          cwd,
          model,
          createdAt,
          updatedAt,
          busy: state.status === 'running',
          turn: state.turn,
          contextUsed: state.lastContextTokens,
          contextWindow: contextWindowFor(this.config, model),
          costUsd: state.totalCostUsd,
        })
      } catch (err) {
        if (!(err instanceof ApiError)) throw err
        if (err.code !== 'not_found') console.warn('[agentshell] Skipping an unreadable session.')
      }
    }
    return sessions.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, limit)
  }

  async create({ cwd = process.cwd(), model = this.config.defaultModel, title }: z.infer<typeof createSessionSchema>) {
    const store = await SessionStore.create(
      this.home,
      { cwd, model, title, approvalMode: this.config.approvalMode },
      this.redact,
    )
    const session = this.controller(store)
    await session.checkpoint()
    this.sessions.set(session.id, session)
    return sessionSummary(session.state())
  }

  get(id: string) {
    let session = this.sessions.get(id)
    if (!session) {
      session = this.controller(SessionStore.load(this.home, id, this.redact))
      this.sessions.set(id, session)
    } else {
      try {
        session.store.check(true)
      } catch (err) {
        // Only the first request should see the stale cursor. The next open must reload from disk.
        this.sessions.delete(id)
        void session.destroy().catch(() => console.warn('[agentshell] Could not release the old session.'))
        throw err
      }
    }
    return session
  }

  open(id: string) {
    try {
      return this.get(id).open()
    } catch (err) {
      if (!(err instanceof ApiError && err.code === 'session_busy')) throw err
      return this.controller(SessionStore.load(this.home, id, this.redact, true)).open()
    }
  }

  async delete(id: string) {
    await this.get(id).destroy(true)
    this.sessions.delete(id)
  }

  async close() {
    await Promise.all([...this.sessions.values()].map((session) => session.destroy()))
    this.sessions.clear()
  }
}
