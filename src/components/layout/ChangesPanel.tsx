import { useQuery, useQueryClient } from '@tanstack/react-query'
import { createContext, useState } from 'react'
import { apiFetch, apiRequest, errorMessage, post } from '../../lib/api'
import { changesSchema, type SessionState, ticketResponseSchema, undoSchema } from '../../shared/protocol'
import { Diff } from './Diff'
import { Icon } from './Icon'
import { PreviewImage } from './PreviewImage'
import './workspace.css'

export const OpenFile = createContext<((file: string) => void) | null>(null)
export type PanelView = { tab: 'changes' } | { tab: 'files'; file: string }

interface Workspace {
  id: string
  path: string
}

function Changes({
  id,
  path,
  state,
  disabled,
  onView,
  notify,
}: Workspace & {
  state: SessionState
  disabled: boolean
  onView: (view: PanelView) => void
  notify: (message: string) => void
}) {
  const cache = useQueryClient()
  const [selected, setSelected] = useState('')
  const [undoing, setUndoing] = useState(false)
  const queryKey = ['workspace', id]
  const { data, error, isFetching } = useQuery({
    queryKey: [...queryKey, 'changes'],
    queryFn: ({ signal }) => apiFetch(`${path}/changes`, changesSchema, { signal }),
    retry: false,
    gcTime: 0,
  })
  function refresh() {
    void cache.invalidateQueries({ queryKey })
  }
  async function undo() {
    if (
      !window.confirm(
        'Restore the entire workspace to the last checkpoint? This also discards manual edits and removes new, non-ignored files.',
      )
    )
      return
    setUndoing(true)
    try {
      const result = await post(`${path}/undo`, undoSchema)
      setSelected('')
      notify(`Restored ${result.restored.length} · Removed ${result.removed.length}`)
      refresh()
    } catch (cause) {
      notify(errorMessage(cause))
    } finally {
      setUndoing(false)
    }
  }
  return (
    <>
      <div className="changes-toolbar">
        <span>{data ? `${data.files.length} changed ${data.files.length === 1 ? 'file' : 'files'}` : 'Changes'}</span>
        <button type="button" disabled={isFetching || undoing} onClick={refresh}>
          Refresh
        </button>
        {state.undoAvailable && data?.commit && data.files.length > 0 && (
          <button
            type="button"
            className="danger"
            disabled={disabled || state.busy || isFetching || undoing}
            onClick={undo}
          >
            {undoing ? 'Restoring…' : 'Undo'}
          </button>
        )}
      </div>
      {error ? (
        <p role="alert" className="danger">
          {errorMessage(error)}
        </p>
      ) : !data ? (
        <p className="muted">Comparing files…</p>
      ) : !data.commit ? (
        <p className="muted">No checkpoint available for this turn.</p>
      ) : data.files.length === 0 ? (
        <p className="muted">No changes since the last checkpoint.</p>
      ) : (
        data.files.map(({ path: file, status, additions, deletions }) => (
          <div className="changed-file" key={file}>
            <button
              type="button"
              aria-expanded={selected === file}
              onClick={() => setSelected(selected === file ? '' : file)}
            >
              <span data-kind={status} title={status}>
                {status[0]?.toUpperCase()}
              </span>
              <span title={file}>{file}</span>
              <span className="added">+{additions}</span>
              <span className="removed">−{deletions}</span>
              <Icon name="down" size={13} />
            </button>
            {selected === file && (
              <>
                <Diff file={file} id={id} path={path} />
                {status !== 'deleted' && (
                  <button
                    type="button"
                    className="file-link"
                    onClick={() => onView({ tab: 'files', file: `./${file}` })}
                  >
                    Preview file
                  </button>
                )}
              </>
            )}
          </div>
        ))
      )}
    </>
  )
}

function FilePreview({ id, path, file }: Workspace & { file: string }) {
  const [failure, setFailure] = useState('')
  const { data, error, isFetching, refetch } = useQuery({
    queryKey: ['workspace', id, 'file', file],
    queryFn: async ({ signal }) => {
      const res = await apiRequest(`${path}/file?${new URLSearchParams({ path: file })}`, { signal })
      return /^image\/(png|jpeg|webp|gif)$/.test(res.headers.get('content-type') ?? '') ? res.blob() : res.text()
    },
    retry: false,
    gcTime: 0,
  })
  async function openOriginal() {
    setFailure('')
    try {
      const { ticket } = await post(`${path}/tickets`, ticketResponseSchema, { scope: `session:${id}:file:${file}` })
      window.open(`${path}/file?${new URLSearchParams({ path: file, ticket })}`, '_blank', 'noopener,noreferrer')
    } catch (cause) {
      setFailure(errorMessage(cause))
    }
  }
  return (
    <>
      <div className="changes-toolbar">
        <span title={file}>{file}</span>
        <button type="button" onClick={() => refetch()} disabled={isFetching}>
          Refresh
        </button>
        {data !== undefined && (
          <button type="button" onClick={openOriginal}>
            Open original
          </button>
        )}
      </div>
      {(failure || error) && (
        <p className="danger" role="alert">
          {failure || errorMessage(error)}
        </p>
      )}
      {typeof data === 'string' ? (
        <pre className="wrap">{data}</pre>
      ) : data ? (
        <PreviewImage file={file} blob={data} />
      ) : (
        isFetching && <p className="muted">Loading file…</p>
      )}
    </>
  )
}

export function ChangesPanel({
  state,
  path,
  view,
  onView,
  disabled,
  notify,
}: {
  state: SessionState
  path: string
  view: PanelView
  onView: (view?: PanelView) => void
  disabled: boolean
  notify: (message: string) => void
}) {
  const { id } = state
  return (
    <aside className="changes-panel" id="workspace-panel" aria-label="Workspace">
      <div className="panel-tabs">
        <button type="button" aria-pressed={view.tab === 'changes'} onClick={() => onView({ tab: 'changes' })}>
          Changes
        </button>
        <button type="button" aria-pressed={view.tab === 'files'} onClick={() => onView({ tab: 'files', file: '' })}>
          Files
        </button>
        <button type="button" aria-label="Close workspace" onClick={() => onView()}>
          <Icon name="close" />
        </button>
      </div>
      <div className="panel-scroll">
        {view.tab === 'changes' ? (
          <Changes id={id} state={state} path={path} disabled={disabled} notify={notify} onView={onView} />
        ) : (
          <>
            <form
              className="files-form"
              onSubmit={(event) => {
                event.preventDefault()
                const file = new FormData(event.currentTarget).get('file')
                if (typeof file === 'string' && file.trim()) onView({ tab: 'files', file })
              }}
            >
              <input
                name="file"
                key={view.file}
                defaultValue={view.file}
                aria-label="File path"
                required
                placeholder="Path in workspace"
                spellCheck={false}
              />
              <button type="submit">Preview</button>
            </form>
            {view.file && <FilePreview key={view.file} id={id} path={path} file={view.file} />}
          </>
        )}
      </div>
    </aside>
  )
}
