import type { ErrorBody, ErrorCode } from '../shared/protocol'

const STATUS_FOR: Record<ErrorCode, number> = {
  bad_request: 400,
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  history_changed: 409,
  session_busy: 409,
  rate_limited: 429,
  internal: 500,
}

export function json(data: unknown, status = 200, headers?: HeadersInit): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: new Headers({ 'content-type': 'application/json; charset=utf-8', ...headers }),
  })
}

/** The one error shape every route and the gateways use (Spec §9.4): {error: {code, message}}. */
export function error(code: ErrorCode, message: string, status: number = STATUS_FOR[code]): Response {
  const body: ErrorBody = { error: { code, message } }
  return json(body, status)
}
