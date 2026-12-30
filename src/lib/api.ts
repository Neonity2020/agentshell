import type { ErrorBody } from '../shared/protocol'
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

export async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers)
  if (token !== null) headers.set('authorization', `Bearer ${token}`)
  if (init.body !== undefined && init.body !== null && !headers.has('content-type')) {
    headers.set('content-type', 'application/json')
  }
  const res = await fetch(path, { ...init, headers })
  if (!res.ok) throw await toApiError(res)
  // The caller names the shape it expects; only the server's routes produce these bodies.
  return (await res.json()) as T
}

async function toApiError(res: Response): Promise<ApiError> {
  let code = 'internal'
  let message = `${res.status} ${res.statusText}`
  try {
    const body = (await res.json()) as Partial<ErrorBody>
    if (body.error !== undefined) {
      code = body.error.code
      message = body.error.message
    }
  } catch {
    // A proxy or a crash answers with something that is not our error shape; the status line is all we have.
  }
  return new ApiError(res.status, code, message)
}
