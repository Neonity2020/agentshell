import type { Router } from '../router'
import { registerPingRoutes } from './ping'

export interface RouteDeps {
  version: string
}

/** Every HTTP route of the server is registered here, and only here. */
export function registerRoutes(router: Router, deps: RouteDeps): void {
  registerPingRoutes(router, deps)
}
