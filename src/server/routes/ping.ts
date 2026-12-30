import type { PingResponse } from '../../shared/protocol'
import { json } from '../http'
import type { Router } from '../router'

export function registerPingRoutes(router: Router, deps: { version: string }): void {
  router.add('GET', '/api/ping', () => {
    const body: PingResponse = { ok: true, version: deps.version }
    return json(body)
  })
}
