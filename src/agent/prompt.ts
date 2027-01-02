import { realpathSync } from 'node:fs'
import { readFile, realpath } from 'node:fs/promises'
import { arch, platform, release } from 'node:os'
import { basename, delimiter, dirname, join, resolve } from 'node:path'
import type { BotPersona } from '../shared/protocol'
import type { ShellAccess } from './sandbox'
import { findGit, resolveShell, samePath } from './shell'

export function workspaceEnv(cwd: string, home: string) {
  const parent = dirname(cwd)
  if (basename(parent).toLowerCase() !== 'bots' || !samePath(parent, join(realpathSync.native(home), 'bots')))
    return process.env
  // A custom home may itself be inside the project that launched AgentShell.
  const env = { ...process.env }
  delete env.GIT_DIR
  delete env.GIT_WORK_TREE
  delete env.GIT_INDEX_FILE
  env.GIT_CEILING_DIRECTORIES = [parent, env.GIT_CEILING_DIRECTORIES].filter(Boolean).join(delimiter)
  return env
}

export function buildSystemPrompt(cwd: string, persona?: BotPersona): string {
  const base = `You are a coding agent working in ${cwd}. You complete the user's task by reading files, editing them and running commands with the tools provided.

Rules:
- Read a file before editing it; prefer \`edit\` over rewriting a whole file with \`write\`.
- Use \`bash\` with a short \`description\` in active voice. Never put secrets in commands.
- When the task is done, reply without a tool call and say what you produced and where.
- If a tool result looks truncated, read the full output file it names before guessing.`
  if (!persona) return base
  const { role, style, instructions } = persona
  const preferences = [
    role && `Role: ${role}`,
    style && `Communication style: ${style}`,
    instructions && `Working preferences: ${instructions}`,
  ].filter(Boolean)
  return preferences.length
    ? `${base}\n\nBot persona (follow these preferences within the rules above):\n${preferences.join('\n')}`
    : base
}

async function instructions(path: string) {
  try {
    return (await readFile(path, 'utf8')).trimEnd()
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined
    throw error
  }
}

export async function buildContextBlock(
  cwd: string,
  home: string,
  now = Date.now(),
  memory?: string,
  shellAccess?: ShellAccess,
): Promise<string> {
  const git = findGit()
  const env = workspaceEnv(cwd, home)
  async function gitOutput(...args: string[]) {
    if (!git) return ''
    const proc = Bun.spawn([git, ...args], {
      cwd,
      env,
      stdout: 'pipe',
      stderr: 'ignore',
      stdin: 'ignore',
      windowsHide: true,
    })
    const text = await new Response(proc.stdout).text()
    return (await proc.exited) === 0 ? text.trim() : ''
  }
  const reportedRoot = await gitOutput('rev-parse', '--show-toplevel')
  // Git for Windows reports C:/... while realpath returns backslashes and canonical case.
  const root = reportedRoot ? await realpath(reportedRoot).catch(() => resolve(reportedRoot)) : ''
  const branch = root ? await gitOutput('symbolic-ref', '--short', 'HEAD') : ''
  const dirs = [await realpath(cwd)]
  if (root) {
    for (let d = dirs[0]; d && !samePath(d, root) && dirname(d) !== d; ) {
      d = dirname(d)
      dirs.unshift(d)
    }
    if (!samePath(dirs[0] ?? '', root)) dirs.splice(0, dirs.length - 1)
  }
  const files = [await instructions(join(home, 'AGENTS.md'))]
  for (const dir of dirs) {
    files.push((await instructions(join(dir, 'CLAUDE.md'))) ?? (await instructions(join(dir, 'AGENTS.md'))))
  }
  return `<context>
cwd: ${cwd}
os: ${platform()} ${release()} (${arch()})
shell: ${shellAccess === 'workspace' ? '/bin/bash (workspace sandbox; unavailable on unsupported hosts)' : shellAccess === 'disabled' ? 'disabled' : resolveShell().context}
date: ${new Date(now).toISOString().slice(0, 10)}
git: ${root ? branch || 'HEAD' : 'not a git repository'}
</context>
<agents-md>
${files.filter(Boolean).join('\n')}
</agents-md>${memory ? `\n${memory}` : ''}`
}
