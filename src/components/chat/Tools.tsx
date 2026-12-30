import { useContext, useState } from 'react'
import { duration, toolTitle } from '../../lib/format'
import type { TimelineItem, ToolItem } from '../../lib/reducer'
import type { ApprovalRequest } from '../../shared/protocol'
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
  const [remember, setRemember] = useState(false)
  return (
    <section className="approval" aria-label="Approval required">
      <strong>
        <Icon name="shield" size={18} /> Allow {request.name}?
      </strong>
      <div>{toolTitle(request)}</div>
      <pre>{argumentsText(request.input)}</pre>
      {request.name === 'bash' && <p>Commands run with your user permissions, without a sandbox.</p>}
      <div className="actions">
        <label>
          <input
            type="checkbox"
            checked={remember}
            disabled={disabled}
            onChange={(event) => setRemember(event.target.checked)}
          />
          Always allow this tool in this session
        </label>
        <button type="button" disabled={disabled} onClick={() => decide('deny', false)}>
          Deny
        </button>
        <button type="button" className="primary" disabled={disabled} onClick={() => decide('allow', remember)}>
          Allow
        </button>
      </div>
    </section>
  )
}

const statusText = {
  running: 'Running',
  awaiting_approval: 'Needs approval',
  ok: 'Done',
  error: 'Failed',
  denied: 'Denied',
  interrupted: 'Interrupted',
}

function ToolCard({ tool }: { tool: ToolItem }) {
  const openFile = useContext(OpenFile)
  const now = useNow(tool.status === 'running')
  const elapsed = tool.status === 'running' ? now - tool.startedAt : tool.durationMs
  const long = tool.output.split('\n', 21).length > 20
  const [expanded, setExpanded] = useState<boolean>()
  return (
    <div className="tool" data-status={tool.status}>
      <div className="tool-title">
        <span>{tool.title}</span>
        <small>
          {statusText[tool.status]}
          {tool.exitCode ? ` · exit ${tool.exitCode}` : ''}
        </small>
        {elapsed !== undefined && <small>{duration(elapsed)}</small>}
      </div>
      {tool.editsContext && <p>The model is editing its context</p>}
      {tool.name === 'bash' && tool.input != null && <pre>$ {argumentsText(tool.input)}</pre>}
      {tool.outputPath && openFile && (
        <button type="button" className="file-link" onClick={() => tool.outputPath && openFile(tool.outputPath)}>
          View full output
        </button>
      )}
      {tool.output && (
        <details
          open={expanded ?? !long}
          onToggle={(e) => {
            if (e.currentTarget.open !== (expanded ?? !long)) setExpanded(e.currentTarget.open)
          }}
        >
          <summary>Output</summary>
          <pre>{tool.output}</pre>
        </details>
      )}
    </div>
  )
}

export function ToolGroup({ group }: { group: Extract<TimelineItem, { kind: 'tools' }> }) {
  const [expanded, setExpanded] = useState<boolean>()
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
        <span>
          {live ? `Running… ${items.at(-1)?.title}` : `Ran ${items.length} command${items.length === 1 ? '' : 's'}`}
        </span>
        {failed > 0 && <span className="danger"> · {failed} failed</span>}
        {interrupted > 0 && <span> · {interrupted} interrupted</span>}
        <Icon name="down" size={14} />
      </summary>
      {items.map((item) => (
        <ToolCard key={`${item.callId}-${item.startedAt}`} tool={item} />
      ))}
    </details>
  )
}
