import { fileSchema, ticketSchema } from '../../shared/protocol'
import { ApiError, body, json, query } from '../http'
import { preview } from '../paths'
import type { Router } from '../router'
import type { RouteDeps } from './index'

export function registerFileRoutes(router: Router, { hub, auth }: RouteDeps) {
  router.add('POST', '/api/sessions/:id/tickets', async (req, { id = '' }) => {
    const { scope } = await body(req, ticketSchema)
    const prefix = `session:${id}:file:`
    if (!scope.startsWith(prefix) || scope === prefix) throw new ApiError('bad_request', 'Invalid file scope.')
    hub.get(id)
    return json(auth.issue(scope))
  })
  router.add('GET', '/api/sessions/:id/file', (req, { id = '' }) => {
    const { path } = query(req, fileSchema)
    return preview(hub.get(id).store, path)
  })
}
