// Wire types shared by the agent engine, the server and the web UI (Spec §4.1). Everything that crosses a layer
// boundary is declared here and nowhere else.

/** Every API error body carries one of these codes (Spec §9.4). */
export type ErrorCode =
  | 'bad_request'
  | 'unauthorized'
  | 'forbidden'
  | 'not_found'
  | 'conflict'
  | 'history_changed'
  | 'session_busy'
  | 'rate_limited'
  | 'internal'

export interface ErrorBody {
  error: { code: ErrorCode; message: string }
}

/** GET /api/ping: the only unauthenticated route, and it reveals nothing but the version. */
export interface PingResponse {
  ok: true
  version: string
}
