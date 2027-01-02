import { Language, useMessages } from '../lib/i18n'
import { noticeText } from '../lib/messages'
import '../components/chat/chat.css'
import { createFileRoute } from '@tanstack/react-router'
import { useCallback, useContext, useEffect, useState } from 'react'
import { Composer } from '../components/chat/Composer'
import { ApprovalBar } from '../components/chat/Tools'
import { Transcript } from '../components/chat/Transcript'
import { PersonaButton } from '../components/layout/BotPersona'
import { ChangesPanel, OpenFile, type PanelView } from '../components/layout/ChangesPanel'
import { Icon } from '../components/layout/Icon'
import { MagpieRoute } from '../components/layout/MagpieRoute'
import { SessionModel } from '../components/layout/ModelField'
import { SessionPath } from '../components/layout/PreviewImage'
import { ActivityLine, ConnectionBanner, ContextMeter, Header, Toasts } from '../components/layout/Status'
import { errorMessage, post } from '../lib/api'
import { folder } from '../lib/format'
import { projectMessages } from '../lib/project-messages'
import { updateThread, useDesktopCommand, useSession, useSessions } from '../lib/session'
import { okSchema, stateResponseSchema } from '../shared/protocol'

function Chat({ id }: { id: string }) {
  const t = useMessages()
  const p = projectMessages[useContext(Language)]
  const { ui, reveal, compaction, path, failure, reconnect, draft, setDraft, send, sending, toast, setToast } =
    useSession(id)
  const { state, approval, connection } = ui
  const { data } = useSessions(id)
  const project = data?.projects?.find((project) => project.id === state?.projectId)
  const [acting, setActing] = useState(false)
  const [panel, setPanel] = useState<PanelView>()
  const openFile = useCallback((file: string) => setPanel({ tab: 'files', file }), [])
  useDesktopCommand('toggle-panel', () => setPanel((current) => (current ? undefined : { tab: 'changes' })))
  const archived = !!state?.projectId && state.archived
  const disabled = connection !== 'live' || !!state?.stopping || !!archived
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
      if (event.key !== 'Escape' || event.repeat || event.isComposing) return
      if (document.querySelector('dialog[open], :popover-open')) return
      if (panel) setPanel(undefined)
      else stop()
    }
    document.addEventListener('keydown', handleEscape)
    return () => document.removeEventListener('keydown', handleEscape)
  })
  const retry = state?.lastError && !state.busy && ui.items.findLast((item) => item.kind === 'user' && !item.queued)

  return (
    <>
      <Header title={state?.title || t.newSession} connection={connection}>
        {state && (
          <>
            <ContextMeter state={state} compaction={compaction} />
            <button
              type="button"
              className="panel-toggle"
              aria-label={t.toggleChanges}
              aria-expanded={!!panel}
              aria-controls="workspace-panel"
              onClick={() => setPanel(panel ? undefined : { tab: 'changes' })}
            >
              <Icon name="branch" />
              <span>{t.changes}</span>
            </button>
          </>
        )}
      </Header>
      <ConnectionBanner connection={connection} />
      {archived && (
        <div className="banner">
          {p.archivedNote}
          <button
            type="button"
            disabled={connection !== 'live' || acting}
            onClick={() => action(updateThread(id, { archived: false }))}
          >
            {p.restore}
          </button>
        </div>
      )}
      {failure && (
        <div className="banner" role="alert">
          {noticeText(t, failure)}
          <button type="button" onClick={reconnect}>
            {t.reconnect}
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
              {state && <MagpieRoute id={id} model={state.model} busy={state.busy} />}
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
                      <small>{state.queued.includes(entry) ? t.steer : t.followUp}</small>
                      <span>
                        {entry.text}
                        {!!entry.images && `${entry.text ? ' · ' : ''}${t.images(entry.images)}`}
                      </span>
                      <button
                        type="button"
                        aria-label={t.remove(entry.text || t.queuedImages)}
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
                  {t.retryLast}
                </button>
              )}
              <Composer
                draft={draft}
                onChange={setDraft}
                onSend={send}
                sending={sending}
                disabled={disabled}
                onStop={state?.busy ? stop : undefined}
                modelPicker={
                  state && <SessionModel model={state.model} path={path} disabled={disabled || state.busy || sending} />
                }
              >
                {state && (
                  <>
                    <span title={state.cwd}>
                      <Icon name={state.bot ? 'bot' : 'folder'} />
                      {state.bot ? `Bots · ${state.bot}` : (project?.name ?? folder(state.cwd))}
                    </span>
                    {state.bot && <PersonaButton bot={state.bot} notify={setToast} />}
                    <span>{state.approvalMode === 'auto' ? t.autoApproval : t.askApproval}</span>
                  </>
                )}
              </Composer>
              <small className="hint">
                {state?.busy ? t.busyHint : state?.approvalMode === 'auto' ? t.autoHint : t.idleHint}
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
