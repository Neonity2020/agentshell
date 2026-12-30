import type { z } from 'zod'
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
    headers: new Headers({
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...headers,
    }),
  })
}

/** The one error shape every route and the gateways use (Spec §9.4): {error: {code, message}}. */
export function error(code: ErrorCode, message: string, status: number = STATUS_FOR[code]): Response {
  const body: ErrorBody = { error: { code, message } }
  return json(body, status)
}

export class ApiError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly status?: number,
  ) {
    super(message)
  }
}

export function query<T>(req: Request, schema: z.ZodType<T>): T {
  const params = new URL(req.url).searchParams
  const fields = Object.fromEntries(params)
  if (Object.keys(fields).length !== params.size) throw new ApiError('bad_request', 'Duplicate query parameter.')
  return schema.parse(fields)
}

const MAX_BODY = 10 * 1024 * 1024
export async function body<T>(req: Request, schema: z.ZodType<T>): Promise<T> {
  const type = req.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase()
  if (type !== 'application/json' || !req.body) throw new ApiError('bad_request', 'Expected a JSON request body.')
  const tooLarge = new ApiError('bad_request', 'Request body exceeds 10 MB.', 413)
  if (Number(req.headers.get('content-length')) > MAX_BODY) throw tooLarge
  const chunks: Uint8Array[] = []
  let length = 0
  for await (const chunk of req.body) {
    length += chunk.byteLength
    if (length > MAX_BODY) throw tooLarge
    chunks.push(chunk)
  }
  try {
    return schema.parse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))))
  } catch {
    throw new ApiError('bad_request', 'Invalid JSON request body.')
  }
}
