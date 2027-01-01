import { useContext, useEffect, useRef, useState } from 'react'
import { errorMessage } from '../../lib/api'
import { Language, useMessages } from '../../lib/i18n'
import { type Notice, noticeText } from '../../lib/messages'
import { projectMessages } from '../../lib/project-messages'
import { useRegisterProject } from '../../lib/session'
import { type Project, pathParam, projectNameSchema } from '../../shared/protocol'
import { Icon } from './Icon'

interface Props {
  cwd?: string
  projects: Project[]
  select(project: Project): void
  allowName?: boolean
}

export function ProjectOptions({ cwd, projects, select, allowName }: Props) {
  const t = useMessages()
  const p = projectMessages[useContext(Language)]
  const register = useRegisterProject()
  const [lastFolder, setLastFolder] = useState('')
  const [name, setName] = useState('')
  const [saving, setSaving] = useState(false)
  const [failure, setFailure] = useState<Notice>('')
  const alive = useRef(true)
  const attempt = useRef(0)
  const paths = new Map(projects.map((project) => [project.cwd, project]))
  const choices = [...paths.keys()]
  if (lastFolder && !paths.has(lastFolder)) choices.push(lastFolder)

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  useEffect(() => {
    const desktop = window.agentShell
    if (!desktop) return
    let cancelled = false
    if (cwd) desktop.rememberFolder(cwd)
    void desktop
      .lastFolder()
      .then((path) => {
        if (!cancelled) setLastFolder(path ?? '')
      })
      .catch(() => console.warn('Could not restore the last folder.'))
    return () => {
      cancelled = true
    }
  }, [cwd])

  async function choose(path: string) {
    if (saving) return
    if (!pathParam.safeParse(path).success) return setFailure({ key: 'invalidProjectPath' })
    const label = name.trim() || undefined
    if (label && !projectNameSchema.safeParse(label).success) return setFailure({ key: 'invalidProjectName' })
    const request = ++attempt.current
    setFailure('')
    setSaving(true)
    try {
      const project = paths.get(path) ?? (await register(path, label))
      if (!alive.current || request !== attempt.current) return
      select(project)
    } catch (error) {
      if (!alive.current || request !== attempt.current) return
      setFailure(errorMessage(error))
    } finally {
      if (alive.current && request === attempt.current) setSaving(false)
    }
  }

  async function browse() {
    if (saving) return
    try {
      const path = await window.agentShell?.pickFolder()
      if (path && alive.current) await choose(path)
    } catch {
      if (alive.current) setFailure({ key: 'pickerError' })
    }
  }

  return (
    <>
      <form
        onSubmit={(event) => {
          event.preventDefault()
          const value = new FormData(event.currentTarget).get('path')
          if (typeof value === 'string') void choose(value.trim())
        }}
      >
        <input
          key={cwd}
          name="path"
          aria-label={t.projectPath}
          aria-invalid={!!failure}
          onChange={() => setFailure('')}
          placeholder={window.agentShell?.platform === 'win32' ? 'C:\\path\\to\\project' : '/path/to/project'}
          defaultValue={cwd}
          required
        />
        {allowName && (
          <input
            aria-label={p.name}
            placeholder={p.optionalName}
            maxLength={120}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        )}
        {/* Disabling the focused control would blur and close the picker before it could show a path error. */}
        <button type="submit" aria-disabled={saving}>
          {saving ? t.saving : t.usePath}
        </button>
      </form>
      {window.agentShell && (
        <button type="button" aria-disabled={saving} onClick={browse}>
          <Icon name="folder" /> {t.browse}
        </button>
      )}
      {failure && <p role="alert">{noticeText(t, failure)}</p>}
      {choices.map((path) => (
        <button
          type="button"
          key={path}
          aria-disabled={saving}
          onClick={() => choose(path)}
          title={path}
          aria-label={path}
          aria-pressed={path === cwd}
        >
          <Icon name="folder" />
          <span>
            {paths.get(path)?.name ?? path}
            {paths.has(path) && <small>{path}</small>}
          </span>
          {path === cwd && <Icon name="check" />}
        </button>
      ))}
    </>
  )
}
