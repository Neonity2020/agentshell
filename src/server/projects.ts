import { randomUUID } from 'node:crypto'
import { lstatSync, realpathSync } from 'node:fs'
import { basename, isAbsolute, join, sep } from 'node:path'
import { type Project, projectListSchema, projectNameSchema, type SessionMeta } from '../shared/protocol'
import { acquireLock, readPrivateJson, releaseLock, writeJsonAtomicSync } from './fs'
import { ApiError } from './http'

const fold = (path: string) => (process.platform === 'win32' ? path.toLowerCase() : path)

// A string survives JSON transport and keeps 64-bit inodes exact on Windows.
export function directoryIdentity(cwd: string): string | null {
  try {
    if (realpathSync.native(cwd) !== cwd) return null
    const stats = lstatSync(cwd, { bigint: true })
    if (!stats.isDirectory()) return null
    return `${stats.dev}:${stats.ino}`
  } catch {
    return null
  }
}

export function projectDirMatches(project: Project) {
  return !!project.dirId && directoryIdentity(project.cwd) === project.dirId
}

function botsRoot(home: string) {
  try {
    return join(realpathSync.native(home), 'bots')
  } catch {
    return join(home, 'bots')
  }
}

export function insideBots(home: string, cwd: string) {
  const root = fold(botsRoot(home))
  const bound = root.endsWith(sep) ? root : root + sep
  const candidates = [cwd]
  try {
    candidates.push(realpathSync.native(cwd))
  } catch {
    // Missing directories only need the lexical check.
  }
  return candidates.some((path) => {
    const target = fold(path)
    return target === root || target.startsWith(bound)
  })
}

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

// Legacy catalogs lack dirId and may contain Bots folders that older builds registered by mistake.
function migrateProjects(home: string, projects: Project[]) {
  let changed = false
  for (let i = projects.length - 1; i >= 0; i--) {
    const project = projects[i]
    if (!project) continue
    if (insideBots(home, project.cwd)) {
      projects.splice(i, 1)
      changed = true
    } else if (project.dirId === undefined) {
      project.dirId = directoryIdentity(project.cwd)
      changed = true
    }
  }
  return changed
}

// Keep the final session.json write and the empty-project check under the same cross-process lock.
export function withProjects<T>(home: string, edit: (projects: Project[]) => T): T {
  const path = join(home, 'projects.lock')
  const lock = acquireLock(path, 'project catalog')
  try {
    const projects = readProjects(home)
    if (migrateProjects(home, projects)) saveProjects(home, projects)
    return edit(projects)
  } finally {
    releaseLock(path, lock)
  }
}

export function saveProjects(home: string, projects: Project[]) {
  writeJsonAtomicSync(join(home, 'projects.json'), projectListSchema.shape.projects.parse(projects))
}

function newProject(cwd: string, name?: string, now = Date.now(), dirId = directoryIdentity(cwd)): Project {
  const fallback = projectNameSchema.safeParse((basename(cwd) || cwd).slice(0, 120))
  return { id: randomUUID(), cwd, dirId, name: name ?? fallback.data ?? 'Project', createdAt: now, updatedAt: now }
}

export function registerProject(home: string, projects: Project[], cwd: string, name?: string) {
  const existing = projects.find((p) => p.cwd === cwd)
  if (existing) {
    if (!projectDirMatches(existing)) throw new ApiError('conflict', 'The project directory has changed.')
    return { project: existing, created: false }
  }
  const project = newProject(cwd, name)
  projects.push(project)
  saveProjects(home, projects)
  return { project, created: true }
}

type Thread = Pick<SessionMeta, 'bot' | 'cwd' | 'projectId' | 'createdAt'>

// Old sessions may be owned by a CLI process. Only their next normal save should rewrite their metadata.
export function linkProjects<T extends Thread>(home: string, sessions: T[]) {
  const candidates = sessions.filter((s) => !s.bot && !s.projectId && !insideBots(home, s.cwd))
  const raw = readProjects(home)
  let projects = raw.filter((project) => !insideBots(home, project.cwd))
  const paths = new Set(projects.map((project) => project.cwd))
  const missing = candidates.filter((session) => !paths.has(session.cwd))
  if (missing.length || projects.some((project) => project.dirId === undefined) || projects.length !== raw.length) {
    projects = withProjects(home, (current) => {
      const byPath = new Map(current.map((project) => [project.cwd, project]))
      let added = false
      for (const { cwd, createdAt } of missing) {
        if (byPath.has(cwd)) continue
        const project = newProject(cwd, undefined, createdAt)
        byPath.set(cwd, project)
        current.push(project)
        added = true
      }
      if (added) saveProjects(home, current)
      return current
    })
  }
  const byPath = new Map(projects.map((project) => [project.cwd, project]))
  const linked = sessions.filter((session) => {
    if (session.bot) return true
    const project = byPath.get(session.cwd)
    if (!project || (session.projectId && session.projectId !== project.id)) return false
    session.projectId = project.id
    return true
  })
  return { projects: [...byPath.values()], sessions: linked }
}
