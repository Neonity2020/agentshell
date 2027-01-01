import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useContext, useState } from 'react'
import { apiFetch, errorMessage } from '../../lib/api'
import { Language, useMessages } from '../../lib/i18n'
import { type Notice, noticeText } from '../../lib/messages'
import { projectMessages } from '../../lib/project-messages'
import { updateThread } from '../../lib/session'
import {
  okSchema,
  type Project,
  projectNameSchema,
  projectResponseSchema,
  type SessionSummary,
  sessionListSchema,
} from '../../shared/protocol'
import { Icon } from './Icon'

export interface Selection {
  project: Project
  thread?: SessionSummary
}

export function ProjectManager({
  project,
  thread,
  hasThreads,
  close,
}: Selection & { hasThreads: boolean; close(): void }) {
  const t = useMessages()
  const p = projectMessages[useContext(Language)]
  const cache = useQueryClient()
  const [value, setValue] = useState(thread ? thread.title : project.name)
  const [error, setError] = useState<Notice>('')
  const [saving, setSaving] = useState(false)
  const path = `/api/projects/${project.id}`
  const archived = useQuery({
    queryKey: ['sessions', 'archived', project.id],
    queryFn: ({ signal }) =>
      apiFetch(`/api/sessions?projectId=${project.id}&archived=1&limit=${Number.MAX_SAFE_INTEGER}`, sessionListSchema, {
        signal,
      }),
    enabled: !thread,
    retry: false,
  })

  async function save(operation: Promise<unknown>) {
    setError('')
    setSaving(true)
    try {
      await operation
      await cache.invalidateQueries({ queryKey: ['sessions'], exact: true })
      close()
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      setSaving(false)
    }
  }

  function rename() {
    const name = projectNameSchema.safeParse(value)
    if (!name.success) return setError({ key: 'invalidProjectName' })
    void save(
      thread
        ? updateThread(thread.id, { title: name.data })
        : apiFetch(path, projectResponseSchema, { method: 'PATCH', body: JSON.stringify({ name: name.data }) }),
    )
  }

  return (
    <div className="project-manager picker-menu">
      <div className="project-path">
        <Icon name="folder" />
        {project.cwd}
      </div>
      <form
        onSubmit={(event) => {
          event.preventDefault()
          rename()
        }}
      >
        <input
          aria-label={thread ? p.title : p.name}
          placeholder={thread ? p.title : p.name}
          value={value}
          maxLength={120}
          onChange={(event) => setValue(event.target.value)}
          required
        />
        <button type="submit" disabled={saving || value.trim() === (thread ? thread.title : project.name)}>
          {saving ? t.saving : p.save}
        </button>
      </form>
      {error && <p role="alert">{noticeText(t, error)}</p>}
      {thread ? (
        <button type="button" disabled={saving} onClick={() => save(updateThread(thread.id, { archived: true }))}>
          <Icon name="archive" />
          {p.archive}
        </button>
      ) : (
        <>
          <h3>{p.archived}</h3>
          {archived.isLoading && <p>{t.loading}</p>}
          {archived.error && <p role="alert">{noticeText(t, errorMessage(archived.error))}</p>}
          {archived.data?.sessions.map((session) => (
            <div className="archived-thread" key={session.id}>
              <span title={session.title}>{session.title || t.newSession}</span>
              <button
                type="button"
                aria-label={`${p.restore} · ${session.title || t.newSession}`}
                disabled={saving}
                onClick={() => save(updateThread(session.id, { archived: false }))}
              >
                {p.restore}
              </button>
            </div>
          ))}
          {archived.data?.sessions.length === 0 && <p>{p.empty}</p>}
          <footer>
            {!hasThreads && archived.data?.sessions.length === 0 ? (
              <button
                type="button"
                disabled={saving}
                onClick={() => {
                  if (window.confirm(p.confirmRemove(project.name)))
                    void save(apiFetch(path, okSchema, { method: 'DELETE' }))
                }}
              >
                <Icon name="trash" />
                {p.remove}
              </button>
            ) : (
              <p>{p.hasThreads}</p>
            )}
          </footer>
        </>
      )}
    </div>
  )
}
