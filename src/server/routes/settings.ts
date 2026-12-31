import { setCredentialSchema, switchModelSchema, updateSettingsSchema } from '../../shared/protocol'
import { ConfigError } from '../config'
import { ApiError, body, json } from '../http'
import type { Router } from '../router'
import type { RouteDeps } from './index'

export function registerSettingsRoutes(router: Router, { hub }: RouteDeps) {
  router.add('GET', '/api/settings', () => json(hub.settings.view()))
  router.add('PUT', '/api/settings', async (req) =>
    json(await hub.settings.update(await body(req, updateSettingsSchema))),
  )
  router.add('POST', '/api/settings/credentials', async (req) => {
    const { provider, apiKey, baseURL } = await body(req, setCredentialSchema)
    try {
      return json(await hub.settings.setCredential(provider, apiKey, baseURL))
    } catch (error) {
      if (error instanceof ConfigError) throw new ApiError('conflict', error.message)
      throw error
    }
  })
  router.add('POST', '/api/sessions/:id/model', async (req, { id = '' }) => {
    const { model } = await body(req, switchModelSchema)
    return json({ state: hub.get(id).setModel(model) })
  })
}
