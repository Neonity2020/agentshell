import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runTurn } from '../../src/agent/loop'
import { TOOLS } from '../../src/agent/tools/registry'
import type { LoopEvent, RunTurnInput } from '../../src/agent/types'
import { transcriptSchema } from '../../src/shared/protocol'
import { scriptedProvider } from '../fake-provider'

export function fixture(steps: Parameters<typeof scriptedProvider>[0] = []) {
  // Windows may supply an 8.3 temp path. Match the long paths returned by fs.promises.realpath.
  const rawRoot = mkdtempSync(join(tmpdir(), 'agentshell-agent-'))
  const root = realpathSync.native(rawRoot)
  const cwd = join(root, 'work')
  const home = join(root, 'home')
  const sessionDir = join(home, 'sessions', 'example')
  mkdirSync(cwd)
  mkdirSync(sessionDir, { recursive: true })
  mkdirSync(join(root, 'config', 'magpie'), { recursive: true })
  // Tests must never discover or authenticate against a real local Magpie instance.
  const isolated = ['AGENTSHELL_HOME', 'XDG_CONFIG_HOME', 'MAGPIE_BASE_URL', 'MAGPIE_API_KEY'] as const
  const previousEnv = isolated.map((key) => [key, process.env[key]] as const)
  process.env.AGENTSHELL_HOME = home
  process.env.XDG_CONFIG_HOME = join(root, 'config')
  delete process.env.MAGPIE_BASE_URL
  delete process.env.MAGPIE_API_KEY
  const provider = scriptedProvider(steps)
  const abort = new AbortController()
  const events: LoopEvent[] = []
  const input: RunTurnInput = {
    cwd,
    sessionDir,
    provider,
    tools: TOOLS,
    userText: 'task',
    model: { provider: 'fake', id: 'scripted' },
    transcript: [],
    signal: abort.signal,
    approvalMode: 'auto',
    takeSteers: () => [],
    requestApproval: async () => false,
    deps: {
      now: Date.now,
      outputDir: join(sessionDir, 'outputs'),
      home,
      shellAccess: 'full', // Scripted shell fixtures are trusted; sandbox behavior is tested separately.
      contextWindow: 200000,
      readRegistry: new Map(),
      persist: async () => {
        transcriptSchema.parse(input.transcript)
      },
      sleep: async () => {},
    },
  }
  return {
    cwd,
    home,
    sessionDir,
    root,
    rawRoot,
    abort,
    provider,
    input,
    events,
    async run(onEvent?: (event: LoopEvent) => void) {
      for await (const event of runTurn(input)) {
        events.push(event)
        onEvent?.(event)
      }
      transcriptSchema.parse(input.transcript)
      return events.at(-1)
    },
    [Symbol.dispose]() {
      for (const [key, value] of previousEnv) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
      // Windows releases a killed process's working-directory handle shortly after exit; retry the removal ourselves
      // because Bun's rmSync does not always honor maxRetries.
      for (let attempt = 0; ; attempt++) {
        try {
          rmSync(root, { recursive: true, force: true })
          break
        } catch (error) {
          if (attempt >= 40) throw error
          Bun.sleepSync(25)
        }
      }
    },
  }
}
