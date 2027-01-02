import { randomUUID } from 'node:crypto'
import { existsSync, realpathSync } from 'node:fs'
import { isAbsolute, join, relative, sep } from 'node:path'
import { z } from 'zod'
import { acquireLock, readPrivateJson, releaseLock, writeJsonAtomicSync } from './fs'
import { ApiError } from './http'

const recordSchema = z.object({
  root: z.string(),
  active: z.object({ pid: z.int().positive(), token: z.string() }).optional(),
  latest: z.object({ session: z.string(), turn: z.int().nonnegative() }).optional(),
})
type Record = z.infer<typeof recordSchema>
const schema = z.array(recordSchema)
// Treat case aliases conservatively on macOS and Windows, including case-sensitive volumes.
const fold = (path: string) => (process.platform === 'linux' ? path : path.toLowerCase())
function inside(root: string, path: string) {
  const rel = relative(root, path)
  return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`))
}
function overlap(a: string, b: string) {
  return inside(a, b) || inside(b, a)
}

function alive(pid: number) {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return !(err instanceof Error && 'code' in err && err.code === 'ESRCH')
  }
}

function workspaceBusy() {
  return new ApiError('session_busy', 'Another thread or process is using this workspace. Try again when it finishes.')
}

/** One registry per home coordinates independent CLI and HTTP processes, including nested projects. */
export class WorkspaceLock {
  private readonly home: string
  private readonly root: string
  constructor(
    home: string,
    private readonly cwd: string,
  ) {
    this.home = realpathSync(home)
    // Resolve once so every later comparison uses the canonical root even when cwd was reached through a link.
    try {
      this.root = fold(realpathSync(cwd))
    } catch {
      // A missing workspace keeps its lexical path and is rejected by acquire().
      this.root = fold(cwd)
    }
  }

  private get path() {
    return join(this.home, 'workspace-locks.json')
  }

  private read(): Record[] {
    return existsSync(this.path) ? schema.parse(readPrivateJson(this.path)) : []
  }

  private transaction<T>(fn: (records: Record[]) => T): T {
    const guard = join(this.home, 'workspace-locks.lock')
    let owner: string
    for (let attempt = 0; ; attempt++) {
      try {
        owner = acquireLock(guard)
        break
      } catch (error) {
        if (!(error instanceof ApiError && error.code === 'session_busy')) throw error
        if (attempt >= 100) throw workspaceBusy()
        Bun.sleepSync(10)
      }
    }
    try {
      const records = this.read()
      for (const record of records) if (record.active && !alive(record.active.pid)) delete record.active
      const result = fn(records)
      writeJsonAtomicSync(
        this.path,
        records.filter((record) => record.active || record.latest),
      )
      return result
    } finally {
      releaseLock(guard, owner)
    }
  }

  canUndo(session: string, turn: number) {
    try {
      const records = this.read()
      return records.some((r) => r.root === this.root && r.latest?.session === session && r.latest.turn === turn)
    } catch {
      return false
    }
  }

  private currentRoot() {
    try {
      return fold(realpathSync(this.cwd))
    } catch {
      throw new ApiError('conflict', 'The workspace directory is no longer available.')
    }
  }

  acquire() {
    if (this.currentRoot() !== this.root) throw new ApiError('conflict', 'Workspace changed on disk.')
    const active = { pid: process.pid, token: randomUUID() }
    this.transaction((records) => {
      if (records.some((r) => r.active && overlap(r.root, this.root))) throw workspaceBusy()
      const record = records.find((r) => r.root === this.root)
      if (record) record.active = active
      else records.push({ root: this.root, active })
    })
    const owned = (records: Record[]) => {
      const record = records.find((r) => r.root === this.root && r.active?.token === active.token)
      if (!record) throw new ApiError('conflict', 'Workspace lock was lost.')
      return record
    }
    return {
      mark: (session: string, turn: number, initial = false) =>
        this.transaction((records) => {
          const record = owned(records)
          if (initial && records.some((r) => overlap(r.root, this.root) && r.latest)) return
          for (const r of records) if (overlap(r.root, this.root)) delete r.latest
          record.latest = { session, turn }
        }),
      release: () =>
        this.transaction((records) => {
          // Another process may already have reaped our record; then there is nothing left to free.
          const record = records.find((r) => r.root === this.root && r.active?.token === active.token)
          if (record) delete record.active
        }),
    }
  }
}
