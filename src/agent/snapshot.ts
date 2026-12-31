import { createHash } from 'node:crypto'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'
import { z } from 'zod'
import type { FileChange } from '../shared/protocol'
import { findGit, samePath } from './shell'

const checkpoints = z.array(
  z.object({
    turn: z.int().nonnegative(),
    commit: z.string().regex(/^[0-9a-f]{40}$/),
    at: z.number(),
  }),
)
export type Checkpoint = z.infer<typeof checkpoints>[number]
const operations = new Map<string, Promise<void>>()
const isWindows = process.platform === 'win32'
const nullDevice = isWindows ? 'NUL' : '/dev/null'

function inside(root: string, path: string) {
  const fold = (value: string) => (isWindows ? value.toLowerCase() : value)
  const base = fold(root)
  const target = fold(path)
  return target === base || target.startsWith(base + sep)
}

export class Snapshots {
  private readonly dir: string
  private readonly home: string
  private readonly entries: Checkpoint[]
  private readonly index: string
  private disabled = false
  private base: string | null = null
  constructor(
    home: string,
    private readonly cwd: string,
    sessionDir: string,
    turn?: number,
    private readonly bot?: string,
  ) {
    this.home = realpathSync.native(home)
    this.dir = join(this.home, 'snapshots', `${createHash('sha1').update(cwd).digest('hex')}.git`)
    this.index = join(sessionDir, '.state', 'git-index')
    const file = join(sessionDir, 'snapshots.json')
    this.entries = existsSync(file) ? checkpoints.parse(JSON.parse(readFileSync(file, 'utf8'))) : []
    const last = this.entries.at(-1)
    if (!findGit()) {
      this.disabled = true
      console.warn('[agentshell] Snapshots disabled. Git is not installed.')
    } else if (last && (turn === undefined || last.turn === turn) && existsSync(join(this.dir, 'HEAD'))) {
      this.base = last.commit
    }
  }

  get commit() {
    return this.disabled ? null : this.base
  }

  private async git(...args: string[]) {
    // Inherited GIT_DIR, GIT_INDEX_FILE, filters and hooks must never select the user's repository.
    const init = args[0] === 'init'
    const flags = init ? [] : [`--git-dir=${this.dir}`, `--work-tree=${this.cwd}`, '-c', `core.hooksPath=${nullDevice}`]
    // Resolve git from PATH or a standard Git for Windows install so Explorer launches can still snapshot.
    const git = findGit() ?? 'git'
    const proc = Bun.spawn([git, ...flags, ...args], {
      cwd: this.cwd,
      env: {
        PATH: process.env.PATH,
        GIT_CONFIG_GLOBAL: nullDevice,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_INDEX_FILE: this.index,
      },
      stdout: 'pipe',
      stderr: 'ignore',
      stdin: 'ignore',
      windowsHide: true,
    })
    const [status, out] = await Promise.all([proc.exited, new Response(proc.stdout).text()])
    if (status !== 0) throw new Error(`git ${args[0]} failed (exit ${status}).`)
    return out
  }

  private async init() {
    if (inside(this.home, this.cwd) && (!this.bot || !samePath(this.cwd, join(this.home, 'bots', this.bot))))
      throw new Error('Workspace is inside AgentShell home.')
    if (existsSync(join(this.dir, 'HEAD'))) return
    await mkdir(this.dir, { recursive: true, mode: 0o700 })
    await this.git('init', '--bare', '--quiet', this.dir)
    await this.git('config', 'core.bare', 'false')
    await this.git('config', 'user.name', 'agentshell')
    await this.git('config', 'user.email', 'agentshell@local')
    const ignore = join(this.dir, 'ignore')
    await writeFile(ignore, '.agentshell/\n', { mode: 0o600 })
    await this.git('config', 'core.excludesFile', ignore)
    const objects = join(this.cwd, '.git', 'objects')
    if (existsSync(objects) && !/[\r\n]/.test(objects)) {
      await writeFile(join(this.dir, 'objects', 'info', 'alternates'), `${objects}\n`, { mode: 0o600 })
    }
  }

  private async stage() {
    if (!samePath(realpathSync(this.cwd), this.cwd)) throw new Error('Workspace changed on disk.')
    const rel = relative(this.cwd, this.home)
    // A custom AGENTSHELL_HOME can be inside the workspace. Never stage server.json, transcripts or this index.
    // Git pathspecs always use forward slashes, including when cwd is on Windows.
    const home = rel.split(sep).join('/')
    if (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)) {
      await this.git('add', '-A', '--', '.', `:(exclude,literal)${home}`)
    } else await this.git('add', '-A', '--', '.')
  }

  private async serial<T>(fn: () => Promise<T>): Promise<T> {
    const previous = operations.get(this.dir)
    const wait = Promise.withResolvers<void>()
    operations.set(this.dir, wait.promise)
    try {
      await previous
      return await fn()
    } finally {
      wait.resolve()
      if (operations.get(this.dir) === wait.promise) operations.delete(this.dir)
    }
  }

  async checkpoint(turn: number, save: (entries: Checkpoint[]) => void) {
    if (this.disabled || (this.base && this.entries.at(-1)?.turn === turn)) return
    try {
      await this.serial(async () => {
        await this.init()
        await this.stage()
        let commit = this.commit
        if (!commit || (await this.git('diff', '--cached', '--name-only', '-z', commit, '--'))) {
          await this.git('commit', '-q', '-m', `turn ${turn}`, '--allow-empty')
          commit = (await this.git('rev-parse', 'HEAD')).trim()
        }
        this.entries.push({ turn, commit, at: Date.now() })
        save(this.entries)
        this.base = commit
      })
    } catch (err) {
      this.disabled = true
      const reason =
        err instanceof Error && err.message.startsWith('git ') ? err.message : 'Git or workspace unavailable.'
      console.warn('[agentshell] Snapshots disabled.', reason)
    }
  }

  private async stagedFiles(commit: string): Promise<FileChange[]> {
    await this.stage()
    const common = ['--cached', '--no-renames', '-z', commit, '--']
    const [names, stats] = await Promise.all([
      this.git('diff', '--name-status', ...common),
      this.git('diff', '--numstat', ...common),
    ])
    const parts = names.split('\0')
    return stats
      .split('\0')
      .filter(Boolean)
      .map((line, i) => {
        const [added, deleted] = line.split('\t', 2)
        const path = parts[2 * i + 1]
        if (!path) throw new Error('Missing path in snapshot.')
        const code = parts[2 * i]
        return {
          path,
          status: code === 'A' ? 'added' : code === 'D' ? 'deleted' : 'modified',
          additions: Number(added) || 0,
          deletions: Number(deleted) || 0,
        }
      })
  }

  changes() {
    return this.serial(async () => {
      const commit = this.commit
      const files = commit ? await this.stagedFiles(commit) : []
      return { commit, files }
    })
  }

  diff(path: string) {
    return this.serial(async () => {
      const commit = this.commit
      if (!commit || !(await this.stagedFiles(commit)).some((f) => f.path === path)) return null
      return this.git(
        'diff',
        '--cached',
        '--no-ext-diff',
        '--no-textconv',
        '--no-renames',
        commit,
        '--',
        `:(literal)${path}`,
      )
    })
  }

  undo() {
    return this.serial(async () => {
      const commit = this.commit
      if (!commit) throw new Error('No checkpoint available.')
      const files = await this.stagedFiles(commit)
      // The private index includes additions. Git removes those paths without cleaning untracked, ignored files.
      if (files.length) await this.git('restore', `--source=${commit}`, '--staged', '--worktree', '--', '.')
      return {
        restored: files.filter((f) => f.status !== 'added').map((f) => f.path),
        removed: files.filter((f) => f.status === 'added').map((f) => f.path),
      }
    })
  }
}
