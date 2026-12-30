import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import pkg from '../../package.json'
import { type AgentConfig, configSchema, DEFAULT_DEEPSEEK_CONTEXT_WINDOW, DEFAULT_MODEL } from '../agent/provider'
import { approvalModeSchema, type ModelRef } from '../shared/protocol'
import { loopbackHost, serverToken } from './ready'

export const PROJECT_ROOT = resolve(import.meta.dir, '..', '..')
export { DEFAULT_MODEL }

export interface ServerConfig {
  background: boolean
  /** $AGENTSHELL_HOME: every file the server writes lives under it. */
  home: string
  host: string
  /** 0 lets the system pick a free port; the real port is published on the READY line and in server.json. */
  port: number
  token: string
  version: string
  /** Directory with the built SPA. null serves no web UI (tests, API-only setups). */
  staticDir: string | null
  /** Origins allowed on state-changing requests besides the server's own, e.g. the Vite dev server's. */
  extraOrigins: string[]
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ConfigError'
  }
}

function parsePort(argv: string[]): number | undefined {
  const index = argv.indexOf('--port')
  if (index === -1) return undefined
  const raw = argv[index + 1]
  const value = Number(raw)
  if (raw === undefined || !Number.isInteger(value) || value < 0 || value > 65535) {
    throw new ConfigError(`--port needs a number between 0 and 65535; got ${raw ?? 'nothing'}`)
  }
  return value
}

function parseEnvPort(raw: string | undefined): number {
  if (raw === undefined || raw === '') return 0
  const value = Number(raw)
  if (!Number.isInteger(value) || value < 0 || value > 65535) {
    throw new ConfigError(`AGENTSHELL_PORT needs a number between 0 and 65535; got ${raw}`)
  }
  return value
}

function parseOrigins(raw: string | undefined): string[] {
  return (raw ?? '')
    .split(',')
    .map((origin) => origin.trim())
    .filter((origin) => origin !== '')
}

export function loadConfig(
  env: Record<string, string | undefined> = process.env,
  argv: string[] = process.argv.slice(2),
): ServerConfig {
  const host = env.AGENTSHELL_HOST ?? '127.0.0.1'
  // Refusing to start is the point: the token model is only safe on an address no other machine can reach.
  if (!loopbackHost.safeParse(host).success) {
    throw new ConfigError(`AGENTSHELL_HOST must be a loopback address (127.0.0.1, ::1 or localhost); got ${host}`)
  }
  const given = env.AGENTSHELL_TOKEN
  if (given !== undefined && !serverToken.safeParse(given).success) {
    throw new ConfigError('AGENTSHELL_TOKEN must have at least 16 characters')
  }
  const staticSetting = env.AGENTSHELL_STATIC_DIR ?? join(PROJECT_ROOT, 'dist')
  return {
    background: argv.includes('--background'),
    home: env.AGENTSHELL_HOME ?? join(homedir(), '.agentshell'),
    host,
    port: parsePort(argv) ?? parseEnvPort(env.AGENTSHELL_PORT),
    token: given ?? randomBytes(32).toString('hex'),
    version: pkg.version,
    // "-" turns the web UI off; anything else is a directory, relative to the project root unless absolute.
    staticDir:
      staticSetting === '-' ? null : isAbsolute(staticSetting) ? staticSetting : resolve(PROJECT_ROOT, staticSetting),
    extraOrigins: parseOrigins(env.AGENTSHELL_EXTRA_ORIGINS),
  }
}

export function readAgentConfig(home: string) {
  const path = join(home, 'config.json')
  try {
    return configSchema.parse(existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {})
  } catch {
    throw new ConfigError('Invalid AgentShell configuration.')
  }
}

export function agentSettings(home: string, config = readAgentConfig(home)) {
  const approval = approvalModeSchema.safeParse(config.approvalMode ?? process.env.AGENTSHELL_APPROVAL ?? 'ask')
  if (!approval.success) throw new ConfigError('Invalid approval mode.')
  const defaultModel = config.defaultModel ?? DEFAULT_MODEL
  return {
    ...config,
    defaultModel,
    models: config.models ?? [{ ...DEFAULT_MODEL, contextWindow: DEFAULT_DEEPSEEK_CONTEXT_WINDOW }],
    approvalMode: approval.data,
    compactionThreshold: config.compactionThreshold ?? 0.7,
    providers: config.providers ?? {},
  }
}

export function contextWindowFor({ contextWindow, models }: AgentConfig, model?: ModelRef) {
  const overrides = typeof contextWindow === 'object' ? contextWindow : undefined
  const fallback = typeof contextWindow === 'number' ? contextWindow : (overrides?.default ?? 200000)
  if (!model) return fallback
  return (
    overrides?.[`${model.provider}/${model.id}`] ??
    models?.find((m) => m.provider === model.provider && m.id === model.id)?.contextWindow ??
    fallback
  )
}
