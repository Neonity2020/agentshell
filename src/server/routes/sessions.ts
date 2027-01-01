import {
  approvalSchema,
  createSessionSchema,
  diffSchema,
  emptyBodySchema,
  eventsSchema,
  historySchema,
  listSessionsSchema,
  magpieRouteQuerySchema,
  sendMessageSchema,
  updateThreadSchema,
} from '../../shared/protocol'
import { ApiError, body, json, query } from '../http'
import { saveImages } from '../paths'
import type { Router } from '../router'
import { eventStream } from '../sse'
import { listBots } from '../store'
import type { RouteDeps } from './index'

export function registerSessionRoutes(router: Router, { hub }: RouteDeps) {
  const root = '/api/sessions'
  const path = `${root}/:id`
  router.add('GET', root, (req) => {
    const options = query(req, listSessionsSchema)
    const { sessions, projects } = hub.catalog(options)
    const bots = listBots(hub.home)
    return json({
      sessions,
      bots: bots.length ? bots : undefined,
      projects: options.includeProjects ? projects : undefined,
    })
  })
  router.add('POST', root, async (req) =>
    json({ session: await hub.create(await body(req, createSessionSchema)) }, 201),
  )
  router.add('GET', path, (req, { id = '' }) => {
    query(req, historySchema)
    return json(hub.open(id))
  })
  router.add('PATCH', path, async (req, { id = '' }) => {
    const patch = await body(req, updateThreadSchema)
    return json({ state: hub.get(id).updateThread(patch) })
  })
  router.add('GET', `${path}/events`, (req, { id = '' }) => {
    const { after } = query(req, eventsSchema)
    return eventStream(req, hub.get(id), after)
  })
  router.add('GET', `${path}/magpie/route`, async (req, { id = '' }) => {
    const { after, wait } = query(req, magpieRouteQuerySchema)
    hub.get(id)
    return json(await hub.settings.magpieRoute(id, { after, wait, signal: req.signal }))
  })
  router.add('POST', `${path}/messages`, async (req, { id = '' }) => {
    const { text, images, mode } = await body(req, sendMessageSchema)
    const session = hub.get(id)
    if (images?.length) session.store.checkThread()
    return json({ ok: true, ...session.send(text, saveImages(session.store, images), mode) }, 202)
  })
  router.add('POST', `${path}/interrupt`, async (req, { id = '' }) => {
    await body(req, emptyBodySchema)
    hub.get(id).interrupt()
    return json({ ok: true }, 202)
  })
  router.add('POST', `${path}/approvals/:callId`, async (req, { id = '', callId = '' }) => {
    const { decision, remember } = await body(req, approvalSchema)
    hub.get(id).approve(callId, decision, remember)
    return json({ ok: true })
  })
  router.add('POST', `${path}/queue/:queueId/remove`, async (req, { id = '', queueId = '' }) => {
    await body(req, emptyBodySchema)
    return json({ state: hub.get(id).unqueue(queueId) })
  })
  router.add('DELETE', path, async (_req, { id = '' }) => {
    await hub.delete(id)
    return json({ ok: true })
  })
  router.add('GET', `${path}/changes`, async (_req, { id = '' }) => json(await hub.get(id).changes()))
  router.add('GET', `${path}/diff`, async (req, { id = '' }) => {
    const { path } = query(req, diffSchema)
    const diff = await hub.get(id).diff(path)
    if (diff === null) throw new ApiError('not_found', 'No diff available.')
    return new Response(diff, { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } })
  })
  router.add('POST', `${path}/undo`, async (req, { id = '' }) => {
    await body(req, emptyBodySchema)
    return json(await hub.get(id).undo())
  })
}
