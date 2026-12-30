import '../components/chat/chat.css'
import { createFileRoute } from '@tanstack/react-router'
import { useCallback, useEffect, useState } from 'react'
import { Composer } from '../components/chat/Composer'
import { ApprovalBar } from '../components/chat/Tools'
import { Transcript } from '../components/chat/Transcript'
import { ChangesPanel, OpenFile, type PanelView } from '../components/layout/ChangesPanel'
import { Icon } from '../components/layout/Icon'
import { SessionModel } from '../components/layout/ModelField'
import { SessionPath } from '../components/layout/PreviewImage'
import { ActivityLine, ConnectionBanner, ContextMeter, Header, Toasts } from '../components/layout/Status'
import { errorMessage, post } from '../lib/api'
import { folder } from '../lib/format'
import { useDesktopCommand, useSession } from '../lib/session'
import { okSchema, stateResponseSchema } from '../shared/protocol'

function Chat({ id }: { id: string }) {
  const { ui, reveal, compaction, path, failure, reconnect, draft, setDraft, send, sending, toast, setToast } =
    useSession(id)
  const { state, approval, connection } = ui
  const [acting, setActing] = useState(false)
  const [panel, setPanel] = useState<PanelView>()
  const openFile = useCallback((file: string) => setPanel({ tab: 'files', file }), [])
  useDesktopCommand('toggle-panel', () => setPanel((current) => (current ? undefined : { tab: 'changes' })))
  const disabled = connection !== 'live' || !!state?.stopping
  async function action(operation: Promise<unknown>) {
    setActing(true)
    try {
      await operation
    } catch (error) {
      setToast(errorMessage(error))
    } finally {
      setActing(false)
    }
  }
  function stop() {
    if (!disabled && state?.busy && !acting) void action(post(`${path}/interrupt`, okSchema))
  }
  useEffect(() => {
    function handleEscape(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.repeat || event.isComposing || document.querySelector('dialog[open]')) return
      if (panel) setPanel(undefined)
      else stop()
    }
    document.addEventListener('keydown', handleEscape)
    return () => document.removeEventListener('keydown', handleEscape)
  })
  const retry = state?.lastError && !state.busy && ui.items.findLast((item) => item.kind === 'user' && !item.queued)

  return (
    <>
      <Header title={state?.title || 'New session'} connection={connection}>
        {state && (
          <>
            <SessionModel model={state.model} path={path} disabled={disabled || state.busy || sending} />
            <ContextMeter state={state} compaction={compaction} />
            <button
              type="button"
              className="panel-toggle"
              aria-label="Toggle changes"
              aria-expanded={!!panel}
              aria-controls="workspace-panel"
              onClick={() => setPanel(panel ? undefined : { tab: 'changes' })}
            >
              <Icon name="branch" />
              <span>Changes</span>
            </button>
          </>
        )}
      </Header>
      <ConnectionBanner connection={connection} />
      {failure && (
        <div className="banner" role="alert">
          {failure}
          <button type="button" onClick={reconnect}>
            Reconnect
          </button>
        </div>
      )}
      <div className="workspace">
        <SessionPath.Provider value={path}>
          <div className="chat-pane">
            <OpenFile.Provider value={openFile}>
              <Transcript sessionId={id} items={ui.items} pendingText={ui.pendingText} reveal={reveal} />
            </OpenFile.Provider>
            <div className="column dock">
              {approval && (
                <ApprovalBar
                  key={approval.callId}
                  request={approval}
                  disabled={disabled || acting}
                  decide={(decision, remember) =>
                    action(
                      post(`${path}/approvals/${encodeURIComponent(approval.callId)}`, okSchema, {
                        decision,
                        remember,
                      }),
                    )
                  }
                />
              )}
              <ActivityLine ui={ui} />
              {state && (
                <div className="queue" aria-live="polite">
                  {[...state.queued, ...state.followups].map((entry) => (
                    <div key={entry.queueId}>
                      <Icon name="clock" size={14} />
                      <small>{state.queued.includes(entry) ? 'Steer' : 'Follow-up'}</small>
                      <span>
                        {entry.text}
                        {!!entry.images &&
                          `${entry.text ? ' · ' : ''}${entry.images} image${entry.images === 1 ? '' : 's'}`}
                      </span>
                      <button
                        type="button"
                        aria-label={`Remove ${entry.text || 'queued images'}`}
                        disabled={disabled || acting}
                        onClick={() =>
                          action(post(`${path}/queue/${encodeURIComponent(entry.queueId)}/remove`, stateResponseSchema))
                        }
                      >
                        <Icon name="close" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
              {retry && retry.kind === 'user' && retry.text && !retry.images && (
                <button
                  type="button"
                  className="retry"
                  disabled={disabled || sending}
                  onClick={() => send({ text: retry.text, images: [] }, 'steer')}
                >
                  Retry last message
                </button>
              )}
              <Composer
                draft={draft}
                onChange={setDraft}
                onSend={send}
                sending={sending}
                disabled={disabled}
                onStop={state?.busy ? stop : undefined}
              >
                {state && (
                  <>
                    <span title={state.cwd}>
                      <Icon name="folder" />
                      {folder(state.cwd)}
                    </span>
                    <span>{state.approvalMode === 'auto' ? 'Auto approval' : 'Ask before changes'}</span>
                  </>
                )}
              </Composer>
              <small className="hint">
                {state?.busy
                  ? 'Enter to steer · Ctrl / ⌘ + Enter to queue · Esc to stop'
                  : state?.approvalMode === 'auto'
                    ? 'Auto approval · Commands run with your user permissions'
                    : 'Enter to send · Shift + Enter for a new line'}
              </small>
            </div>
          </div>
        </SessionPath.Provider>
        {panel && state && (
          <ChangesPanel
            state={state}
            view={panel}
            onView={setPanel}
            path={path}
            disabled={disabled || sending}
            notify={setToast}
          />
        )}
      </div>
      <Toasts message={toast} dismiss={setToast} />
    </>
  )
}

function Session() {
  const { sessionId } = Route.useParams()
  return <Chat key={sessionId} id={sessionId} />
}

export const Route = createFileRoute('/s/$sessionId')({ component: Session })
