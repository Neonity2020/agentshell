import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import type { z } from 'zod'
import type { Provider } from '../agent/types'
import {
  type createSessionSchema,
  type listSessionsSchema,
  type SessionSummary,
  sessionIdSchema,
} from '../shared/protocol'
import { contextWindowFor } from './config'
import { SessionController } from './controller'
import { ApiError } from './http'
import { SettingsStore } from './settings'
import { readMetadata, SessionStore, sessionSummary } from './store'

export class Hub {
  private readonly sessions = new Map<string, SessionController>()
  readonly settings: SettingsStore

  constructor(
    readonly home: string,
    token: string,
    provider?: Provider,
  ) {
    this.settings = new SettingsStore(home, provider, token)
  }

  private controller(store: SessionStore) {
    try {
      return new SessionController(store, () => this.settings.options(store))
    } catch {
      store.release()
      throw new ApiError('history_changed', 'Could not load session metadata.')
    }
  }

  get busy() {
    return this.sessions.values().some((session) => session.busy)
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
          bot: meta.bot,
          model,
          createdAt,
          updatedAt,
          busy: state.status === 'running',
          turn: state.turn,
          contextUsed: state.lastContextTokens,
          contextWindow: contextWindowFor(this.settings.config, model),
          costUsd: state.totalCostUsd,
        })
      } catch (err) {
        if (!(err instanceof ApiError)) throw err
        if (err.code !== 'not_found') console.warn('[agentshell] Skipping an unreadable session.')
      }
    }
    return sessions.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, limit)
  }

  async create({ cwd, bot, model = this.settings.config.defaultModel, title }: z.infer<typeof createSessionSchema>) {
    const store = await SessionStore.create(
      this.home,
      { cwd, bot, model, title, approvalMode: this.settings.config.approvalMode },
      this.settings.redact,
    )
    const session = this.controller(store)
    await session.checkpoint()
    this.sessions.set(session.id, session)
    return sessionSummary(session.state())
  }

  get(id: string) {
    let session = this.sessions.get(id)
    if (!session) {
      session = this.controller(SessionStore.load(this.home, id, this.settings.redact))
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
      return this.controller(SessionStore.load(this.home, id, this.settings.redact, true)).open()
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
