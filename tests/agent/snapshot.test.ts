import { expect, test } from 'bun:test'
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { type Checkpoint, Snapshots } from '../../src/agent/snapshot'
import { SessionStore } from '../../src/server/store'
import { fixture } from './fixture'

async function git(cwd: string, ...args: string[]) {
  const cmd = Bun.spawn(['git', '-c', 'user.name=test', '-c', 'user.email=test@local', ...args], {
    cwd,
    env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const output = await new Response(cmd.stdout).text()
  if (await cmd.exited) throw new Error('Fixture git command failed.')
  return output.trim()
}

test('private checkpoints restore worktree edits, deletions and additions without touching HEAD or the real index', async () => {
  using f = fixture()
  const file = (s: string) => join(f.cwd, s)
  await git(f.cwd, 'init', '-q')
  writeFileSync(file('.gitignore'), 'skip/\n')
  writeFileSync(file('file'), 'committed\n')
  writeFileSync(file('gone'), 'old\n')
  await git(f.cwd, 'add', '.')
  await git(f.cwd, 'commit', '-qm', 'base')
  writeFileSync(file('file'), 'staged\n')
  await git(f.cwd, 'add', 'file')
  writeFileSync(file('file'), 'keep local\n')
  const head = await git(f.cwd, 'rev-parse', 'HEAD')
  const index = readFileSync(file('.git/index'))
  const store = await SessionStore.create(f.home, { model: f.input.model, cwd: f.cwd, approvalMode: 'ask' })
  const snapshots = new Snapshots(f.home, f.cwd, store.dir)
  const save = (entries: Checkpoint[]) => store.replace('snapshots.json', entries)
  await snapshots.checkpoint(0, save)
  const commit = snapshots.commit
  expect(commit).toMatch(/^[a-f0-9]{40}$/)
  await snapshots.checkpoint(1, save)
  expect(snapshots.commit).toBe(commit)
  mkdirSync(file('skip'))
  writeFileSync(file('skip/ignored'), 'ignored')
  writeFileSync(file('file'), 'edit\nsecond line\n')
  // Tabs are not legal in Windows filenames; spaces exercise the same non-trivial path handling there.
  const added = process.platform === 'win32' ? 'new file' : 'new\tfile'
  writeFileSync(file(added), 'new')
  unlinkSync(file('gone'))
  expect(await snapshots.changes()).toEqual({
    commit,
    files: [
      { path: 'file', status: 'modified', additions: 2, deletions: 1 },
      { path: 'gone', status: 'deleted', additions: 0, deletions: 1 },
      { path: added, status: 'added', additions: 1, deletions: 0 },
    ],
  })
  expect(await snapshots.diff('file')).toContain('-keep local')
  expect(await snapshots.undo()).toEqual({ restored: ['file', 'gone'], removed: [added] })
  expect(readFileSync(file('file'), 'utf8')).toBe('keep local\n')
  expect(readFileSync(file('gone'), 'utf8')).toBe('old\n')
  expect(readFileSync(file('skip/ignored'), 'utf8')).toBe('ignored')
  expect(existsSync(file(added))).toBe(false)
  expect(await snapshots.changes()).toEqual({ commit, files: [] })
  writeFileSync(file('file'), 'different baseline')
  await snapshots.checkpoint(2, save)
  expect(snapshots.commit).not.toBe(commit)
  expect(JSON.parse(readFileSync(join(store.dir, 'snapshots.json'), 'utf8'))).toMatchObject([
    { turn: 0, commit },
    { turn: 1, commit },
    { turn: 2 },
  ])
  const reopened = new Snapshots(f.home, f.cwd, store.dir)
  writeFileSync(file('file'), 'next')
  await reopened.undo()
  expect(readFileSync(file('file'), 'utf8')).toBe('different baseline')
  expect(await git(f.cwd, 'rev-parse', 'HEAD')).toBe(head)
  expect(readFileSync(file('.git/index'))).toEqual(index)
  store.release()
})

test('a custom home inside the workspace stays outside snapshot contents and undo', async () => {
  using f = fixture()
  const home = join(f.rawRoot, 'work', 'custom[home]')
  const store = await SessionStore.create(home, { model: f.input.model, cwd: f.cwd, approvalMode: 'ask' })
  const snapshots = new Snapshots(home, f.cwd, store.dir)
  await snapshots.checkpoint(0, (entries) => store.replace('snapshots.json', entries))
  expect(snapshots.commit).toBeTruthy()
  writeFileSync(join(home, 'server.json'), '{}')
  writeFileSync(join(f.cwd, 'created'), 'new')
  expect((await snapshots.changes()).files.map((file) => file.path)).toEqual(['created'])
  await snapshots.undo()
  expect(existsSync(join(home, 'server.json'))).toBe(true)
  expect(existsSync(join(store.dir, 'session.json'))).toBe(true)
  store.release()
})
test('a missing checkpoint never exposes an older turn as an undo target after restart', async () => {
  using f = fixture()
  const store = await SessionStore.create(f.home, { model: f.input.model, cwd: f.cwd, approvalMode: 'ask' })
  const save = (entries: Checkpoint[]) => store.replace('snapshots.json', entries)
  const snapshots = new Snapshots(f.home, f.cwd, store.dir)
  await snapshots.checkpoint(0, save)
  writeFileSync(join(f.cwd, 'keep'), 'current')
  const restarted = new Snapshots(f.home, f.cwd, store.dir, 1)
  expect(await restarted.changes()).toEqual({ files: [], commit: null })
  await expect(restarted.undo()).rejects.toThrow('No checkpoint')
  await restarted.checkpoint(2, save)
  expect(restarted.commit).toBeTruthy()
  expect((await restarted.changes()).files).toEqual([])
  expect(readFileSync(join(f.cwd, 'keep'), 'utf8')).toBe('current')
  store.release()
})
