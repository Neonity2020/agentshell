import { expect, test } from 'bun:test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { buildContextBlock, buildSystemPrompt } from '../../src/agent/prompt'
import { fixture } from './fixture'

test('system prompt has a stable prefix', () => {
  expect(buildSystemPrompt('/project')).toMatchSnapshot()
})

test('personas append only configured preferences after the base rules', () => {
  const empty = { role: '', style: '', instructions: '' }
  expect(buildSystemPrompt('/project', empty)).toBe(buildSystemPrompt('/project'))
  expect(buildSystemPrompt('/project', { ...empty, style: '直截了当' })).not.toContain('Role:')
  expect(
    buildSystemPrompt('/project', {
      role: 'Tutor',
      style: '直截了当',
      instructions: 'Give an example.\nAsk a question.',
    }),
  ).toMatchSnapshot()
})

test('environment and instructions appear once from home to git root to cwd', async () => {
  using f = fixture()
  const cwd = join(f.cwd, 'sub')
  mkdirSync(cwd)
  writeFileSync(join(f.home, 'AGENTS.md'), 'home')
  writeFileSync(join(f.cwd, 'AGENTS.md'), 'project')
  writeFileSync(join(cwd, 'AGENTS.md'), 'ignored')
  writeFileSync(join(cwd, 'CLAUDE.md'), 'sub')
  const git = Bun.spawnSync(['git', 'init', '--quiet', '-b', 'main'], { cwd: f.cwd })
  expect(git.exitCode).toBe(0)
  const block = await buildContextBlock(cwd, f.home, Date.UTC(2026, 11, 30))
  expect(
    block
      .replace(cwd, '/project/sub')
      .replace(/^os: .*$/m, 'os: test')
      .replace(/^shell: .*$/m, 'shell: test'),
  ).toMatchSnapshot()
})

test('a plain folder does not inherit files above it', async () => {
  using f = fixture()
  writeFileSync(join(f.root, 'AGENTS.md'), 'unrelated')
  writeFileSync(join(f.cwd, 'AGENTS.md'), 'included')
  const block = await buildContextBlock(f.cwd, f.home)
  expect(block).toContain('git: not a git repository')
  expect(block).toContain('included')
  expect(block).not.toContain('unrelated')
})

test('the environment block names the shell policy that actually runs commands', async () => {
  using f = fixture()
  const shell = async (access: 'workspace' | 'disabled' | 'full' | undefined) =>
    (await buildContextBlock(f.cwd, f.home, undefined, undefined, access)).match(/^shell: .*$/m)?.[0]
  expect(await shell(undefined)).toBe(await shell('workspace'))
  expect(await shell('workspace')).toMatch(process.platform === 'win32' ? /^shell: disabled/ : /\/bin\/bash/)
  expect(await shell('disabled')).toBe('shell: disabled')
  expect(await shell('full')).not.toBe(await shell('workspace'))
})
