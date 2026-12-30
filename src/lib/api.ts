import type { z } from 'zod'
import { errorBodySchema } from '../shared/protocol'
import { bootstrapToken } from './token'

let token: string | null = null

/** Call once at startup, before the first request: reads the token from the URL or from storage. */
export function bootstrap(): void {
  token = bootstrapToken(new URL(window.location.href), window.localStorage, (href) =>
    window.history.replaceState(null, '', href),
  )
}

export function setToken(next: string | null): void {
  token = next
}

export function getToken(): string | null {
  return token
}

/** A non-2xx answer from the server, with the code and message of its error shape. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

export async function apiRequest(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers)
  if (token !== null) headers.set('authorization', `Bearer ${token}`)
  if (init.body != null && !headers.has('content-type')) headers.set('content-type', 'application/json')
  const res = await fetch(path, { ...init, headers, mode: 'same-origin', redirect: 'error' })
  if (res.ok) return res
  const body = errorBodySchema.safeParse(await res.json().catch(() => null))
  if (body.success) {
    const { code, message } = body.data.error
    throw new ApiError(res.status, code, message)
  }
  throw new ApiError(res.status, 'internal', `Request failed (HTTP ${res.status}).`)
}

export async function apiFetch<T>(path: string, schema: z.ZodType<T>, init?: RequestInit): Promise<T> {
  const res = await apiRequest(path, init)
  const result = schema.safeParse(await res.json().catch(() => null))
  if (!result.success) throw new ApiError(res.status, 'internal', 'Invalid server response.')
  return result.data
}

export function post<T>(path: string, schema: z.ZodType<T>, body: unknown = {}) {
  return apiFetch(path, schema, { method: 'POST', body: JSON.stringify(body) })
}

export function errorMessage(error: unknown) {
  if (error instanceof ApiError) {
    if (error.status === 401) return 'Open the latest link printed by the AgentShell server to reconnect.'
    return error.message
  }
  return 'Cannot reach the local server. Check that AgentShell is running.'
}
