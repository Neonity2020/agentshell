import { createProjectSchema, projectIdSchema, renameProjectSchema } from '../../shared/protocol'
import { ApiError, body, json } from '../http'
import { getProject, registerProject, saveProjects, withProjects } from '../projects'
import type { Router } from '../router'
import { workspace } from '../store'
import type { RouteDeps } from './index'

export function registerProjectRoutes(router: Router, { hub }: RouteDeps) {
  const root = '/api/projects'
  const path = `${root}/:id`
  function checkName(name: string) {
    if (hub.settings.redact(name) !== name)
      throw new ApiError('bad_request', 'Remove credentials from the project name.')
    return name
  }
  router.add('GET', root, () => json({ projects: hub.catalog({ limit: 0, archived: '0' }).projects }))
  router.add('POST', root, async (req) => {
    const { cwd, name } = await body(req, createProjectSchema)
    const target = await workspace(hub.home, cwd)
    const { project, created } = withProjects(hub.home, (projects) =>
      registerProject(hub.home, projects, target.cwd, name && checkName(name)),
    )
    return json({ project }, created ? 201 : 200)
  })
  router.add('PATCH', path, async (req, { id }) => {
    const { name } = await body(req, renameProjectSchema)
    return withProjects(hub.home, (projects) => {
      const project = getProject(projects, projectIdSchema.parse(id))
      project.name = checkName(name)
      project.updatedAt = Date.now()
      saveProjects(hub.home, projects)
      return json({ project })
    })
  })
  router.add('DELETE', path, (_req, { id }) => {
    hub.removeProject(projectIdSchema.parse(id))
    return json({ ok: true })
  })
}
