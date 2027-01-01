import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import {
  type MagpieAuth,
  type MagpieModel,
  type MagpieRoute,
  type MagpieRouteResponse,
  type MagpieStatus,
  magpieRouteResponseSchema,
  magpieStatusSchema,
  type providerProtocol,
  providerUrlSchema,
  type Settings,
} from '../../shared/protocol'

export const MAGPIE_DEFAULT_PORT = 3425
export const MAGPIE_DEFAULT_BASE_URL = `http://127.0.0.1:${MAGPIE_DEFAULT_PORT}`
export const MAGPIE_DEFAULT_PROTOCOL = 'anthropic'
export const MAGPIE_LOCAL_KEY = 'magpie-agentshell'
export const MAGPIE_DEFAULT_ENV = 'MAGPIE_API_KEY'
export const MAGPIE_REFRESH_TIMEOUT_MS = 5000
export const MAGPIE_ROUTE_GRACE_MS = 5000

type Providers = Settings['providers']
type ProviderConfig = Providers[string]
type Protocol = z.infer<typeof providerProtocol>

export interface MagpieCatalog {
  reachable?: boolean
  version?: string
  checkedAt?: number
  error?: string
  models: MagpieModel[]
}

const portSchema = z.object({
  port: z.union([
    z.int().min(1).max(65535),
    z.string().regex(/^\d+$/).transform(Number).pipe(z.int().min(1).max(65535)),
  ]),
})

function settingsPort(env: NodeJS.ProcessEnv = process.env): number | undefined {
  const configHome = env.XDG_CONFIG_HOME?.trim() || join(homedir(), '.config')
  try {
    const parsed = portSchema.safeParse(JSON.parse(readFileSync(join(configHome, 'magpie', 'settings.json'), 'utf8')))
    return parsed.success ? parsed.data.port : undefined
  } catch {
    // Magpie is optional; a missing or unreadable settings file falls back to the default port.
    return undefined
  }
}

/** Normalizes a gateway root; a trailing /v1 is the same gateway. */
export function normalizeMagpieBaseUrl(raw: string): string | undefined {
  const value = raw.trim()
  if (!providerUrlSchema.safeParse(value).success) return undefined
  const url = URL.parse(value)
  if (!url) return undefined
  let pathname = url.pathname.replace(/\/+$/, '')
  if (pathname.toLowerCase().endsWith('/v1')) pathname = pathname.slice(0, -3).replace(/\/+$/, '')
  return `${url.origin}${pathname}`
}

export function magpieBaseUrl(providers?: Providers): string {
  const configured = providers?.magpie?.baseURL
  if (configured) {
    const normalized = normalizeMagpieBaseUrl(configured)
    if (normalized) return normalized
  }
  const fromEnv = process.env.MAGPIE_BASE_URL
  if (fromEnv) {
    const normalized = normalizeMagpieBaseUrl(fromEnv)
    if (normalized) return normalized
  }
  return `http://127.0.0.1:${settingsPort() ?? MAGPIE_DEFAULT_PORT}`
}

export function magpieProtocol(providers?: Providers): Protocol {
  return providers?.magpie?.compatible ?? MAGPIE_DEFAULT_PROTOCOL
}

export function magpieEnvName(config?: ProviderConfig): string {
  return config?.apiKeyEnv ?? MAGPIE_DEFAULT_ENV
}

export function isMagpieLoopback(baseURL: string): boolean {
  const url = URL.parse(baseURL)
  if (!url) return false
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (host === 'localhost' || host === '::1') return true
  const parts = host.split('.')
  return (
    parts.length === 4 && parts[0] === '127' && parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255)
  )
}

export function magpieExplicitKey(
  config: ProviderConfig | undefined,
  storedKey: string | undefined,
): { apiKey: string; source: 'env' | 'file' } | undefined {
  const env = process.env[magpieEnvName(config)]?.trim()
  if (env) return { apiKey: env, source: 'env' }
  if (storedKey) return { apiKey: storedKey, source: 'file' }
  return undefined
}

export function magpieCredential(
  providers: Providers | undefined,
  keys: Record<string, string>,
): { apiKey?: string; auth: MagpieAuth } {
  const explicit = magpieExplicitKey(providers?.magpie, keys.magpie)
  if (explicit) return { apiKey: explicit.apiKey, auth: explicit.source }
  return isMagpieLoopback(magpieBaseUrl(providers)) ? { apiKey: MAGPIE_LOCAL_KEY, auth: 'local' } : { auth: 'missing' }
}

function authHeaders(compatible: Protocol, apiKey: string, accept = 'application/json'): Headers {
  const headers = new Headers({ accept })
  if (compatible === 'anthropic') headers.set('x-api-key', apiKey)
  else headers.set('authorization', `Bearer ${apiKey}`)
  return headers
}

const upstreamModelSchema = z.object({
  id: z.string().min(1),
  display_name: z.string().optional(),
  owned_by: z.string().optional(),
  context_window: z.int().positive().optional(),
  context_length: z.int().positive().optional(),
  max_output_tokens: z.int().positive().optional(),
  reasoning: z.boolean().optional(),
  reasoning_levels: z.array(z.string()).optional(),
  modalities: z
    .object({
      input: z.array(z.string()).optional(),
      output: z.array(z.string()).optional(),
    })
    .optional(),
  magpie_label: z.string().optional(),
  native_endpoints: z.array(z.string()).optional(),
})

function compact<T extends object>(value: T): T {
  for (const key of Object.keys(value)) {
    if (value[key as keyof T] === undefined) delete value[key as keyof T]
  }
  return value
}

function parseMagpieModel(raw: unknown): MagpieModel {
  const model = upstreamModelSchema.parse(raw)
  const contextWindow = model.context_window ?? model.context_length
  return compact({
    id: model.id,
    displayName: model.display_name,
    ownedBy: model.owned_by,
    contextWindow,
    maxOutputTokens: model.max_output_tokens,
    reasoning: model.reasoning,
    reasoningLevels: model.reasoning_levels,
    inputModalities: model.modalities?.input,
    outputModalities: model.modalities?.output,
    label: model.magpie_label,
    nativeEndpoints: model.native_endpoints,
    routeGroup: model.id.startsWith('auto/') || model.id.startsWith('group/'),
  })
}

export function parseMagpieModels(raw: unknown): MagpieModel[] {
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object' && Array.isArray((raw as { data?: unknown }).data)
      ? (raw as { data: unknown[] }).data
      : undefined
  if (!list) throw new Error('The Magpie gateway returned an invalid model list.')
  return list.map(parseMagpieModel)
}

class MagpieProbeError extends Error {}

async function probeCatalog(
  root: string,
  compatible: Protocol,
  apiKey: string,
  signal: AbortSignal,
  timeoutMs: number,
): Promise<{ models: MagpieModel[]; version?: string }> {
  const hello = fetch(`${root}/api/hello`, { signal, redirect: 'error' })
    .then(async (response) => {
      if (!response.ok) return undefined
      const body = z.object({ version: z.string().optional() }).safeParse(await response.json().catch(() => null))
      return body.success && body.data.version ? body.data.version : undefined
    })
    .catch(() => undefined)
  let response: Response
  try {
    response = await fetch(`${root}/v1/models`, {
      headers: authHeaders(compatible, apiKey),
      signal,
      redirect: 'error',
    })
  } catch {
    throw new MagpieProbeError('Could not reach the Magpie gateway.')
  }
  if (!response.ok) throw new MagpieProbeError(`The Magpie gateway answered HTTP ${response.status}.`)
  let body: unknown
  try {
    body = await response.json()
  } catch {
    throw new MagpieProbeError('The Magpie gateway returned an invalid model list.')
  }
  let models: MagpieModel[]
  try {
    models = parseMagpieModels(body)
  } catch {
    throw new MagpieProbeError('The Magpie gateway returned an invalid model list.')
  }
  let versionTimer: ReturnType<typeof setTimeout> | undefined
  const version = await Promise.race([
    hello,
    new Promise<undefined>((resolve) => {
      versionTimer = setTimeout(() => resolve(undefined), Math.min(timeoutMs, 250))
    }),
  ])
  if (versionTimer) clearTimeout(versionTimer)
  return { models, version }
}

export async function refreshMagpieCatalog(
  providers: Providers | undefined,
  keys: Record<string, string>,
  redact: (text: string) => string = (text) => text,
): Promise<MagpieCatalog> {
  const checkedAt = Date.now()
  const root = magpieBaseUrl(providers)
  const compatible = magpieProtocol(providers)
  const { apiKey, auth } = magpieCredential(providers, keys)
  if (auth === 'missing' || !apiKey) {
    return {
      reachable: false,
      checkedAt,
      error: 'Set the Magpie API key for this gateway address in Settings.',
      models: [],
    }
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), MAGPIE_REFRESH_TIMEOUT_MS)
  try {
    const { models, version } = await probeCatalog(
      root,
      compatible,
      apiKey,
      controller.signal,
      MAGPIE_REFRESH_TIMEOUT_MS,
    )
    return compact({
      reachable: true,
      version,
      checkedAt,
      models,
    })
  } catch (error) {
    const message = error instanceof MagpieProbeError ? error.message : 'Could not reach the Magpie gateway.'
    return { reachable: false, checkedAt, error: redact(message), models: [] }
  } finally {
    clearTimeout(timer)
  }
}

export function magpieStatus(
  providers: Providers | undefined,
  keys: Record<string, string>,
  catalog: MagpieCatalog,
): MagpieStatus {
  const { auth } = magpieCredential(providers, keys)
  return magpieStatusSchema.parse(
    compact({
      baseURL: magpieBaseUrl(providers),
      compatible: magpieProtocol(providers),
      auth,
      reachable: catalog.reachable,
      version: catalog.version,
      checkedAt: catalog.checkedAt,
      error: catalog.error,
      models: catalog.models,
    }),
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function optionalString(value: unknown): string | undefined {
  if (typeof value === 'string' && value.length > 0) return value
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return undefined
}

function normalizeFail(value: unknown): string | undefined {
  const direct = optionalString(value)
  if (direct !== undefined) return direct
  if (isRecord(value)) {
    for (const key of ['message', 'reason', 'error', 'kind', 'code', 'status', 'name', 'type', 'fail']) {
      const found = optionalString(value[key])
      if (found !== undefined) return found
    }
    try {
      return JSON.stringify(value)
    } catch {
      return undefined
    }
  }
  return undefined
}

function normalizeRule(rule: unknown): { rule?: string; pick?: string } {
  if (typeof rule === 'string') return rule ? { rule } : {}
  if (!isRecord(rule)) return {}
  const name =
    optionalString(rule.name) ??
    optionalString(rule.id) ??
    optionalString(rule.rule) ??
    optionalString(rule.label) ??
    optionalString(rule.title) ??
    optionalString(rule.kind)
  const pick = optionalString(rule.pick)
  return compact({ rule: name, pick })
}

function normalizeRoute(raw: unknown): MagpieRoute | undefined {
  if (!isRecord(raw)) return undefined
  const normalized = normalizeRule(raw.rule)
  const tries = Array.isArray(raw.tries)
    ? raw.tries.map((entry) => {
        if (!isRecord(entry)) return {}
        return compact({
          model: optionalString(entry.model),
          account: optionalString(entry.account),
          status: optionalString(entry.status),
          fail: normalizeFail(entry.fail),
          error: normalizeFail(entry.error),
        })
      })
    : undefined
  return compact({
    asked: optionalString(raw.asked),
    group: optionalString(raw.group),
    rule: normalized.rule,
    pick: normalized.pick ?? optionalString(raw.pick),
    model: optionalString(raw.model),
    effort: optionalString(raw.effort),
    tries,
    done: typeof raw.done === 'boolean' ? raw.done : undefined,
    status: optionalString(raw.status),
    served: optionalString(raw.served),
  })
}

export function normalizeMagpieRouteResponse(raw: unknown, session: string): MagpieRouteResponse | undefined {
  if (!isRecord(raw)) return undefined
  const seq = raw.seq
  if (typeof seq !== 'number' || !Number.isInteger(seq) || seq < 0) return undefined
  if (!('route' in raw)) return undefined
  let route: MagpieRoute | null
  if (raw.route === null) route = null
  else {
    const parsed = normalizeRoute(raw.route)
    if (!parsed) return undefined
    route = parsed
  }
  const result = magpieRouteResponseSchema.safeParse({ route, seq, session })
  return result.success ? result.data : undefined
}

export async function fetchMagpieRoute(
  providers: Providers | undefined,
  keys: Record<string, string>,
  options: { session: string; after?: number; wait?: number; signal?: AbortSignal },
): Promise<MagpieRouteResponse> {
  const empty: MagpieRouteResponse = { route: null, seq: 0, session: options.session }
  const root = magpieBaseUrl(providers)
  const compatible = magpieProtocol(providers)
  const { apiKey, auth } = magpieCredential(providers, keys)
  if (auth === 'missing' || !apiKey) return empty
  const params = new URLSearchParams({ session: options.session })
  if (options.after !== undefined) params.set('after', String(options.after))
  if (options.wait !== undefined) params.set('wait', String(options.wait))
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), (options.wait ?? 0) * 1000 + MAGPIE_ROUTE_GRACE_MS)
  const abort = () => controller.abort()
  if (options.signal) {
    if (options.signal.aborted) controller.abort()
    else options.signal.addEventListener('abort', abort, { once: true })
  }
  try {
    const response = await fetch(`${root}/v1/magpie/route?${params}`, {
      headers: authHeaders(compatible, apiKey),
      signal: controller.signal,
      redirect: 'error',
    })
    if (!response.ok) return empty
    let raw: unknown
    try {
      raw = await response.json()
    } catch {
      return empty
    }
    return normalizeMagpieRouteResponse(raw, options.session) ?? empty
  } catch {
    return empty
  } finally {
    clearTimeout(timer)
    options.signal?.removeEventListener('abort', abort)
  }
}
