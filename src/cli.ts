import { realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { parseArgs } from 'node:util'
import { z } from 'zod'
import { configSchema, createProvider } from './agent/provider'
import type { Provider } from './agent/types'
import { createRedactor } from './server/auth'
import { SessionController } from './server/controller'
import { SessionStore } from './server/store'
import { approvalModeSchema, modelRefSchema, type WireEvent } from './shared/protocol'

const usage = 'Usage: bun run cli -- [-p "task"] [--cwd DIR] [--model provider/id]'
const flags = z.strictObject({
  prompt: z.string().trim().min(1).optional(),
  cwd: z
    .string()
    .min(1)
    .default(() => process.cwd()),
  model: z
    .string()
    .regex(/^[^\s/]+\/\S+$/)
    .optional(),
})
async function settings(argv: string[]) {
  const { values } = parseArgs({
    args: argv[0] === '--' ? argv.slice(1) : argv,
    options: { prompt: { type: 'string', short: 'p' }, cwd: { type: 'string' }, model: { type: 'string' } },
  })
  const args = flags.parse(values)
  const home = resolve(
    z
      .string()
      .min(1)
      .parse(process.env.AGENTSHELL_HOME ?? join(homedir(), '.agentshell')),
  )
  const file = Bun.file(join(home, 'config.json'))
  const config = configSchema.parse((await file.exists()) ? await file.json() : {})
  const cwd = await realpath(args.cwd)
  if (!(await stat(cwd)).isDirectory()) throw new Error('Expected a directory')
  const ref = args.model
  const model = ref
    ? modelRefSchema.parse({ provider: ref.slice(0, ref.indexOf('/')), id: ref.slice(ref.indexOf('/') + 1) })
    : (config.defaultModel ?? { provider: 'anthropic', id: 'claude-sonnet-4-6' })
  const approvalMode = config.approvalMode ?? approvalModeSchema.parse(process.env.AGENTSHELL_APPROVAL ?? 'ask')
  const window = config.contextWindow
  const contextWindow =
    typeof window === 'number' ? window : (window?.[`${model.provider}/${model.id}`] ?? window?.default ?? 200000)
  return { home, cwd, approvalMode, model, contextWindow, providers: config.providers, prompt: args.prompt }
}

export async function runCli(argv: string[], provider?: Provider): Promise<number> {
  const args = await settings(argv).catch(() => null)
  if (!args) {
    console.error(`Invalid CLI arguments, workspace or configuration.\n${usage}`)
    return 1
  }
  const { home, cwd, approvalMode, model, contextWindow, providers, prompt } = args
  const redact = createRedactor(...Object.values(providers ?? {}).flatMap((p) => p.apiKeyEnv ?? []))
  const log = (message: string) => console.error(redact(message))
  const terminal = process.stdin.isTTY === true
  let rl: ReturnType<typeof createInterface> | undefined
  let answer = ''
  let approval: AbortController | undefined
  function onEvent(event: WireEvent) {
    switch (event.type) {
      case 'model_call':
        answer = ''
        log(`[model] ${model.provider}/${model.id}`)
        break
      case 'text':
        answer += event.delta
        break
      case 'tool_start':
        log(`[tool] ${event.description ?? event.name}`)
        break
      case 'tool_end':
        log(`[${event.status}] ${event.name}`)
        break
      case 'retry':
        log(`[retry] ${event.reason} Waiting ${event.delayMs}ms.`)
        break
      case 'error':
        log(`[error] ${event.message}`)
        break
      case 'turn_end':
        log(`[${event.status}] ${event.commands} tools, ${event.durationMs}ms`)
        break
    }
  }
  let controller: SessionController | undefined
  function interrupt() {
    if (controller?.busy) {
      controller.interrupt()
      approval?.abort()
    } else rl?.close()
  }
  try {
    const store = await SessionStore.create(home, { cwd, model, approvalMode }, redact)
    controller = new SessionController(store, {
      provider: provider ?? createProvider({ model, sessionDir: store.dir, providers }),
      contextWindow,
      onEvent,
      async requestApproval(req) {
        if (!terminal || !rl) {
          log(`[denied] ${req.name} requires interactive approval.`)
          return false
        }
        approval = new AbortController()
        try {
          const reply = await rl.question(redact(`Allow ${req.name} ${JSON.stringify(req.input)}? [y/N] `), {
            signal: approval.signal,
          })
          return /^(y|yes)$/i.test(reply.trim())
        } finally {
          approval = undefined
        }
      },
    })
    // readline consumes piped lines immediately, so attach the iterator before the next await.
    if (terminal || prompt === undefined)
      rl = createInterface({ input: process.stdin, output: process.stderr, terminal })
    process.on('SIGINT', interrupt)
    rl?.on('SIGINT', interrupt)
    rl?.on('close', () => approval?.abort())
    log(`[session] ${store.meta.id} · bash runs as your user without a sandbox · ${approvalMode}`)
    const session = controller
    async function send(text: string) {
      answer = ''
      session.send(text)
      const status = await session.settled
      if (status === 'done') console.log(redact(answer))
      return status === 'done' ? 0 : status === 'interrupted' ? 130 : 1
    }
    if (prompt !== undefined) return await send(prompt)
    if (!rl) return 1
    let exit = 0
    if (terminal) rl.prompt()
    for await (const line of rl) {
      const text = z.string().trim().parse(line)
      if (text) exit = await send(text)
      if (terminal) rl.prompt()
    }
    return exit
  } catch (err) {
    log(
      err instanceof z.ZodError || err instanceof SyntaxError
        ? 'Invalid session or model configuration.'
        : err instanceof Error
          ? err.message
          : 'Could not complete the task.',
    )
    return 1
  } finally {
    process.off('SIGINT', interrupt)
    rl?.close()
  }
}

if (import.meta.main) process.exitCode = await runCli(process.argv.slice(2))
