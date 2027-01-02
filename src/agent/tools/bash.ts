import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import { workspaceEnv } from '../prompt'
import { workspaceShell } from '../sandbox'
import type { ToolDef } from '../types'

const schema = z.strictObject({
  command: z.string().trim().min(1),
  description: z.string().trim().min(1),
  timeoutSec: z.number().optional(),
})
export const bash: ToolDef<z.infer<typeof schema>> = {
  name: 'bash',
  description:
    'Run a shell command subject to the workspace shell permissions. The default workspace sandbox restricts writes and networking; unavailable sandboxes deny execution. Give a short active-voice description. Never include secrets.',
  schema,
  readOnly: false,
  async execute({ command, timeoutSec = 120 }, ctx) {
    const { signal } = ctx
    signal.throwIfAborted()
    const env = Object.fromEntries(
      Object.entries(workspaceEnv(ctx.cwd, dirname(dirname(ctx.sessionDir)))).filter(
        ([key]) => !/(?:TOKEN|API_KEY|PASSWORD|SECRET|TICKET)$/i.test(key),
      ),
    )
    const scratch = await realpath(await mkdtemp(join(tmpdir(), 'agentshell-shell-')))
    let shell: ReturnType<typeof workspaceShell>
    try {
      signal.throwIfAborted()
      shell = workspaceShell(
        command,
        ctx.cwd,
        dirname(dirname(ctx.sessionDir)),
        scratch,
        ctx.shellAccess ?? 'workspace',
        env,
      )
    } catch (error) {
      await rm(scratch, { recursive: true, force: true })
      throw error
    }
    const { proc } = shell
    let timedOut = false
    const kill = () => shell.kill()
    const timer = setTimeout(
      () => {
        timedOut = true
        kill()
      },
      Math.max(1, Math.min(600, timeoutSec)) * 1000,
    )
    signal.addEventListener('abort', kill, { once: true })
    if (signal.aborted) kill()
    const chunks: string[] = []
    async function collect(stream: typeof proc.stdout) {
      for await (const delta of stream.pipeThrough(new TextDecoderStream())) {
        chunks.push(delta)
        ctx.emit({ type: 'tool_output', callId: ctx.callId, delta, at: Date.now() })
      }
    }
    try {
      const [code] = await Promise.all([proc.exited, collect(proc.stdout), collect(proc.stderr)])
      signal.throwIfAborted()
      const exitCode = timedOut ? 124 : code
      const output = `exit code: ${exitCode}\n${timedOut ? 'Command timed out\n' : ''}${chunks.join('')}`
      return { output, isError: exitCode !== 0, exitCode }
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', kill)
      if (ctx.shellAccess !== 'full' || (proc.exitCode === null && !proc.signalCode)) kill()
      await rm(scratch, { recursive: true, force: true })
    }
  },
}
