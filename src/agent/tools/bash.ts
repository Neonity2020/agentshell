import { dirname } from 'node:path'
import { z } from 'zod'
import { workspaceEnv } from '../prompt'
import type { ToolDef } from '../types'

const schema = z.strictObject({
  command: z.string().trim().min(1),
  description: z.string().trim().min(1),
  timeoutSec: z.number().optional(),
})
export const bash: ToolDef<z.infer<typeof schema>> = {
  name: 'bash',
  description:
    'Run bash -lc as the current user, without a sandbox. Give a short active-voice description. Never include secrets.',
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
    const proc = Bun.spawn(['bash', '-lc', command], {
      cwd: ctx.cwd,
      env,
      detached: true,
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
    })
    let timedOut = false
    function kill() {
      try {
        process.kill(-proc.pid, 'SIGKILL')
      } catch (err) {
        if (!(err instanceof Error && 'code' in err && err.code === 'ESRCH')) proc.kill('SIGKILL')
      }
    }
    const timer = setTimeout(
      () => {
        timedOut = true
        kill()
      },
      Math.max(1, Math.min(600, timeoutSec)) * 1000,
    )
    signal.addEventListener('abort', kill, { once: true })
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
      if (proc.exitCode === null && !proc.signalCode) kill()
    }
  },
}
