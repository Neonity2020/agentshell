import { readFile, realpath } from 'node:fs/promises'
import { arch, platform, release } from 'node:os'
import { dirname, join } from 'node:path'

export function buildSystemPrompt(cwd: string): string {
  return `You are a coding agent working in ${cwd}. You complete the user's task by reading files, editing them and running commands with the tools provided.

Rules:
- Read a file before editing it; prefer \`edit\` over rewriting a whole file with \`write\`.
- Use \`bash\` with a short \`description\` in active voice. Never put secrets in commands.
- When the task is done, reply without a tool call and say what you produced and where.
- If a tool result looks truncated, read the full output file it names before guessing.`
}

async function instructions(path: string) {
  try {
    return (await readFile(path, 'utf8')).trimEnd()
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined
    throw error
  }
}

export async function buildContextBlock(cwd: string, home: string, now = Date.now()): Promise<string> {
  const git = Bun.which('git')
  async function gitOutput(...args: string[]) {
    if (!git) return ''
    const proc = Bun.spawn([git, ...args], { cwd, stdout: 'pipe', stderr: 'ignore' })
    const text = await new Response(proc.stdout).text()
    return (await proc.exited) === 0 ? text.trim() : ''
  }
  const root = await gitOutput('rev-parse', '--show-toplevel')
  const branch = root ? await gitOutput('symbolic-ref', '--short', 'HEAD') : ''
  const dirs = [await realpath(cwd)]
  if (root) {
    for (let d = dirs[0]; d && d !== root && dirname(d) !== d; ) {
      d = dirname(d)
      dirs.unshift(d)
    }
    if (dirs[0] !== root) dirs.splice(0, dirs.length - 1)
  }
  const files = [await instructions(join(home, 'AGENTS.md'))]
  for (const dir of dirs) {
    files.push((await instructions(join(dir, 'CLAUDE.md'))) ?? (await instructions(join(dir, 'AGENTS.md'))))
  }
  return `<context>
cwd: ${cwd}
os: ${platform()} ${release()} (${arch()})
shell: ${process.env.SHELL ?? 'bash'} (commands run in bash -lc)
date: ${new Date(now).toISOString().slice(0, 10)}
git: ${root ? branch || 'HEAD' : 'not a git repository'}
</context>
<agents-md>
${files.filter(Boolean).join('\n')}
</agents-md>`
}
