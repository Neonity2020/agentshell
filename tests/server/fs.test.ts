import { expect, test } from 'bun:test'
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { writeFileAtomic } from '../../src/server/fs'

async function withTempDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'agentshell-fs-'))
  try {
    await run(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

test('creates the directory and the file with exactly the modes asked for', async () => {
  await withTempDir(async (dir) => {
    const path = join(dir, 'nested', 'state.json')
    await writeFileAtomic(path, '{"a":1}', 0o600)
    expect(await readFile(path, 'utf8')).toBe('{"a":1}')
    if (process.platform !== 'win32') {
      expect((await stat(path)).mode & 0o777).toBe(0o600)
      expect((await stat(join(dir, 'nested'))).mode & 0o777).toBe(0o700)
    }
  })
})

test('replaces an existing file and leaves no temp file behind', async () => {
  await withTempDir(async (dir) => {
    const path = join(dir, 'server.json')
    await writeFile(path, 'old', { mode: 0o644 })
    await writeFileAtomic(path, 'new', 0o600)
    expect(await readFile(path, 'utf8')).toBe('new')
    if (process.platform !== 'win32') expect((await stat(path)).mode & 0o777).toBe(0o600)
    expect(await readdir(dir)).toEqual(['server.json'])
  })
})

test("two writers to the same path never see each other's temp file", async () => {
  await withTempDir(async (dir) => {
    const path = join(dir, 'shared.json')
    await Promise.all([writeFileAtomic(path, 'one'), writeFileAtomic(path, 'two')])
    expect(['one', 'two']).toContain(await readFile(path, 'utf8'))
    expect(await readdir(dir)).toEqual(['shared.json'])
  })
})
