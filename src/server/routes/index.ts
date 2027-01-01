import type { createAuth } from '../auth'
import type { Hub } from '../hub'
import type { Router } from '../router'
import { registerExtensionRoutes } from './extensions'
import { registerFileRoutes } from './files'
import { registerPingRoutes } from './ping'
import { registerProjectRoutes } from './projects'
import { registerSessionRoutes } from './sessions'
import { registerSettingsRoutes } from './settings'

export interface RouteDeps {
  version: string
  hub: Hub
  auth: ReturnType<typeof createAuth>
}

export function registerRoutes(router: Router, deps: RouteDeps): void {
  registerPingRoutes(router, deps)
  registerProjectRoutes(router, deps)
  registerSessionRoutes(router, deps)
  registerFileRoutes(router, deps)
  registerSettingsRoutes(router, deps)
  registerExtensionRoutes(router, deps)
}
