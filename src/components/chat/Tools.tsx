import { useContext, useState } from 'react'
import { duration, toolTitle } from '../../lib/format'
import { useMessages } from '../../lib/i18n'
import type { TimelineItem, ToolItem } from '../../lib/reducer'
import type { ApprovalRequest } from '../../shared/protocol'
import { requiresFreshApproval } from '../../shared/protocol'
import { OpenFile } from '../layout/ChangesPanel'
import { Icon } from '../layout/Icon'
import { useNow } from '../layout/Status'

function argumentsText(input: unknown) {
  if (input && typeof input === 'object') {
    if ('command' in input && typeof input.command === 'string') return input.command
    if ('content' in input && typeof input.content === 'string') return input.content
    if (
      'oldText' in input &&
      'newText' in input &&
      typeof input.oldText === 'string' &&
      typeof input.newText === 'string'
    )
      return `- ${input.oldText.replaceAll('\n', '\n- ')}\n+ ${input.newText.replaceAll('\n', '\n+ ')}`
  }
  return JSON.stringify(input, null, 2)
}

interface ApprovalProps {
  request: ApprovalRequest
  disabled: boolean
  decide(decision: 'allow' | 'deny', remember: boolean): void
}

export function ApprovalBar({ request, disabled, decide }: ApprovalProps) {
  const t = useMessages()
  const [remember, setRemember] = useState(false)
  const once = requiresFreshApproval(request.name)
  return (
    <section className="approval" aria-label={t.approvalRequired}>
      <strong>
        <Icon name="shield" size={18} /> {t.allowTool(request.name)}
      </strong>
      <div>{toolTitle(request)}</div>
      <pre>{once ? JSON.stringify(request.input, null, 2) : argumentsText(request.input)}</pre>
      {request.name === 'bash' && <p>{t.commandWarning}</p>}
      <div className="actions">
        {!once && (
          <label>
            <input
              type="checkbox"
              checked={remember}
              disabled={disabled}
              onChange={(event) => setRemember(event.target.checked)}
            />
            {t.rememberTool}
          </label>
        )}
        <button type="button" disabled={disabled} onClick={() => decide('deny', false)}>
          {t.deny}
        </button>
        <button
          type="button"
          className="primary"
          disabled={disabled}
          onClick={() => decide('allow', !once && remember)}
        >
          {t.allow}
        </button>
      </div>
    </section>
  )
}

function ToolCard({ tool }: { tool: ToolItem }) {
  const t = useMessages()
  const openFile = useContext(OpenFile)
  const now = useNow(tool.status === 'running')
  const elapsed = tool.status === 'running' ? now - tool.startedAt : tool.durationMs
  const output = tool.output || (tool.status === 'denied' ? t.deniedByUser : '')
  const long = output.split('\n', 21).length > 20
  const [expanded, setExpanded] = useState<boolean>()
  return (
    <div className="tool" data-status={tool.status}>
      <div className="tool-title">
        <span>{tool.title}</span>
        <small>
          {t.toolStatus[tool.status]}
          {tool.exitCode ? ` · ${t.exit} ${tool.exitCode}` : ''}
        </small>
        {elapsed !== undefined && <small>{duration(elapsed, t)}</small>}
      </div>
      {tool.editsContext && <p>{t.editingContext}</p>}
      {tool.name === 'bash' && tool.input != null && <pre>$ {argumentsText(tool.input)}</pre>}
      {tool.outputPath && openFile && (
        <button type="button" className="file-link" onClick={() => tool.outputPath && openFile(tool.outputPath)}>
          {t.fullOutput}
        </button>
      )}
      {output && (
        <details
          open={expanded ?? !long}
          onToggle={(e) => {
            if (e.currentTarget.open !== (expanded ?? !long)) setExpanded(e.currentTarget.open)
          }}
        >
          <summary>{t.output}</summary>
          <pre>{output}</pre>
        </details>
      )}
    </div>
  )
}

export function ToolGroup({ group }: { group: Extract<TimelineItem, { kind: 'tools' }> }) {
  const [expanded, setExpanded] = useState<boolean>()
  const t = useMessages()
  const { items, live } = group
  const failed = items.filter((item) => item.status === 'error' || item.status === 'denied').length
  const interrupted = items.filter((item) => item.status === 'interrupted').length
  const open = expanded ?? live
  return (
    <details
      className="tools"
      open={open}
      onToggle={(e) => {
        if (e.currentTarget.open !== open) setExpanded(e.currentTarget.open)
      }}
    >
      <summary>
        <Icon name="mark" />
        <span>{live ? `${t.running} ${items.at(-1)?.title ?? ''}` : t.ran(t.commands(items.length))}</span>
        {failed > 0 && <span className="danger"> · {t.failed(failed)}</span>}
        {interrupted > 0 && <span> · {t.interrupted(interrupted)}</span>}
        <Icon name="down" size={14} />
      </summary>
      {items.map((item) => (
        <ToolCard key={`${item.callId}-${item.startedAt}`} tool={item} />
      ))}
    </details>
  )
}
