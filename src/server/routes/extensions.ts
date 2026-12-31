import { extensionUpdateSchema, mcpServerSchema } from '../../shared/protocol'
import { readExtensions, saveExtensions } from '../extensions'
import { ApiError, body, json } from '../http'
import type { Router } from '../router'
import type { RouteDeps } from './index'

export function registerExtensionRoutes(router: Router, { hub }: RouteDeps) {
  let writing = Promise.resolve()
  router.add('GET', '/api/extensions', () => json(readExtensions(hub.home)))
  router.add('PUT', '/api/extensions', async (req) => {
    const update = await body(req, extensionUpdateSchema)
    const result = writing.then(() => saveExtensions(hub.home, update))
    writing = result.then(
      () => undefined,
      () => undefined,
    )
    return json(await result)
  })
  router.add('POST', '/api/extensions/test', async (req) => {
    const server = await body(req, mcpServerSchema)
    const { connectMcp } = await import('../../agent/mcp')
    try {
      await using connection = await connectMcp(server, hub.home, req.signal)
      return json({ tools: connection.names })
    } catch {
      throw new ApiError(
        'bad_request',
        'MCP connection failed. Check the endpoint or command and environment variables.',
      )
    }
  })
}
