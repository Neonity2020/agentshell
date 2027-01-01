import { randomUUID } from 'node:crypto'
import { basename, isAbsolute, join } from 'node:path'
import { type Project, projectListSchema, projectNameSchema, type SessionMeta } from '../shared/protocol'
import { acquireLock, readPrivateJson, releaseLock, writeJsonAtomicSync } from './fs'
import { ApiError } from './http'

export function readProjects(home: string) {
  try {
    const projects = projectListSchema.shape.projects.parse(readPrivateJson(join(home, 'projects.json')))
    const ids = new Set<string>()
    const paths = new Set<string>()
    for (const { id, cwd } of projects) {
      if (!isAbsolute(cwd) || paths.has(cwd) || ids.has(id)) throw new Error()
      ids.add(id)
      paths.add(cwd)
    }
    return projects
  } catch (err) {
    if (err instanceof Error && 'code' in err && err.code === 'ENOENT') return []
    throw new ApiError('conflict', 'Expected a valid, private projects.json file.')
  }
}

export function getProject(projects: Project[], id: string) {
  const project = projects.find((p) => p.id === id)
  if (!project) throw new ApiError('not_found', 'Project not found.')
  return project
}

// Keep the final session.json write and the empty-project check under the same cross-process lock.
export function withProjects<T>(home: string, edit: (projects: Project[]) => T): T {
  const path = join(home, 'projects.lock')
  const lock = acquireLock(path)
  try {
    return edit(readProjects(home))
  } finally {
    releaseLock(path, lock)
  }
}

export function saveProjects(home: string, projects: Project[]) {
  writeJsonAtomicSync(join(home, 'projects.json'), projectListSchema.shape.projects.parse(projects))
}

function newProject(cwd: string, name?: string, now = Date.now()): Project {
  const fallback = projectNameSchema.safeParse((basename(cwd) || cwd).slice(0, 120))
  return { id: randomUUID(), cwd, name: name ?? fallback.data ?? 'Project', createdAt: now, updatedAt: now }
}

export function registerProject(home: string, projects: Project[], cwd: string, name?: string) {
  const existing = projects.find((p) => p.cwd === cwd)
  if (existing) return { project: existing, created: false }
  const project = newProject(cwd, name)
  projects.push(project)
  saveProjects(home, projects)
  return { project, created: true }
}

type Thread = Pick<SessionMeta, 'bot' | 'cwd' | 'projectId' | 'createdAt'>

// Old sessions may be owned by a CLI process. Only their next normal save should rewrite their metadata.
export function linkProjects<T extends Thread>(home: string, sessions: T[]) {
  const index = (projects: Project[]) => new Map(projects.map((project) => [project.cwd, project]))
  let byPath = index(readProjects(home))
  const missing = sessions.filter((s) => !s.bot && !s.projectId && !byPath.has(s.cwd))
  if (missing.length) {
    withProjects(home, (current) => {
      byPath = index(current)
      for (const { cwd, createdAt } of missing) {
        if (!byPath.has(cwd)) byPath.set(cwd, newProject(cwd, undefined, createdAt))
      }
      if (current.length !== byPath.size) saveProjects(home, [...byPath.values()])
    })
  }
  const linked = sessions.filter((session) => {
    if (session.bot) return true
    const project = byPath.get(session.cwd)
    if (!project || (session.projectId && session.projectId !== project.id)) return false
    session.projectId = project.id
    return true
  })
  return { projects: [...byPath.values()], sessions: linked }
}
