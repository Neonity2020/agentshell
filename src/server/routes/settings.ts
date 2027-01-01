import {
  botPersonaSchema,
  emptyBodySchema,
  setCredentialSchema,
  settingsQuerySchema,
  switchModelSchema,
  updateSettingsSchema,
  webSearchUpdateSchema,
} from '../../shared/protocol'
import { ConfigError } from '../config'
import { ApiError, body, json, query } from '../http'
import type { Router } from '../router'
import type { RouteDeps } from './index'

export function registerSettingsRoutes(router: Router, { hub }: RouteDeps) {
  router.add('GET', '/api/settings/web-search', () => json(hub.settings.webSearch()))
  router.add('PUT', '/api/settings/web-search', async (req) =>
    json(await hub.settings.updateWebSearch(await body(req, webSearchUpdateSchema))),
  )
  router.add('GET', '/api/settings/magpie', () => json(hub.settings.magpieStatus()))
  router.add('POST', '/api/settings/magpie/refresh', async (req) => {
    await body(req, emptyBodySchema)
    return json(await hub.settings.refreshMagpie())
  })
  router.add('GET', '/api/settings', (req) => {
    const { bot } = query(req, settingsQuerySchema)
    return json(bot ? hub.settings.persona(bot) : hub.settings.view())
  })
  router.add('PUT', '/api/settings', async (req) => {
    const { bot } = query(req, settingsQuerySchema)
    if (bot) return json(await hub.settings.setPersona(bot, await body(req, botPersonaSchema)))
    return json(await hub.settings.update(await body(req, updateSettingsSchema)))
  })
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
