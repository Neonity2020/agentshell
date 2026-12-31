import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useContext, useEffect, useRef, useState } from 'react'
import { apiFetch, errorMessage } from '../../lib/api'
import { extensionMessages } from '../../lib/extension-messages'
import { Language, useMessages } from '../../lib/i18n'
import { type Notice, noticeText } from '../../lib/messages'
import {
  extensionsSchema,
  MAX_SKILL,
  type McpServer,
  mcpServerSchema,
  mcpTestSchema,
  type Skill,
} from '../../shared/protocol'
import { Toasts } from './Status'

const queryKey = ['extensions']
const lines = (text: string) =>
  text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
const skillConfig = (skills: Skill[]) => skills.map(({ source, enabled }) => ({ source, enabled }))

export function ExtensionsSettings() {
  const t = useMessages()
  const p = extensionMessages[useContext(Language)]
  const cache = useQueryClient()
  const { data, error, refetch } = useQuery({
    queryKey,
    queryFn: ({ signal }) => apiFetch('/api/extensions', extensionsSchema, { signal }),
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  })
  const [saving, setSaving] = useState(false)
  const [failure, setFailure] = useState<Notice>('')
  const [toast, setToast] = useState<Notice>('')
  const [serverDialog, setServerDialog] = useState<{ index?: number; server?: McpServer }>()
  const [skillDialog, setSkillDialog] = useState<{ index?: number; skill?: Skill }>()

  async function commit(servers: McpServer[], skills: { source: string; enabled: boolean }[], message: Notice) {
    if (!data) throw new Error('Extensions are not loaded.')
    setSaving(true)
    try {
      const saved = await apiFetch('/api/extensions', extensionsSchema, {
        method: 'PUT',
        body: JSON.stringify({ revision: data.revision, servers, skills }),
      })
      cache.setQueryData(queryKey, saved)
      setFailure('')
      setToast(message)
    } finally {
      setSaving(false)
    }
  }

  async function change(action: () => Promise<void>) {
    if (!data || saving) return
    setFailure('')
    try {
      await action()
    } catch (cause) {
      setFailure(errorMessage(cause))
    }
  }

  async function saveServer(server: McpServer) {
    if (!data) throw new Error('Extensions are not loaded.')
    const servers =
      serverDialog?.index === undefined
        ? [...data.servers, server]
        : data.servers.map((entry, index) => (index === serverDialog.index ? server : entry))
    await commit(servers, skillConfig(data.skills), p.saved)
  }

  async function saveSkill(source: string) {
    if (!data) throw new Error('Extensions are not loaded.')
    const skills = skillConfig(data.skills)
    const enabled = skillDialog?.skill?.enabled ?? true
    if (skillDialog?.index === undefined) skills.push({ source, enabled })
    else skills[skillDialog.index] = { source, enabled }
    await commit(data.servers, skills, p.saved)
  }

  function toggleServer(index: number, enabled: boolean) {
    if (!data) return
    void change(async () => {
      await commit(
        data.servers.map((server, current) => (current === index ? { ...server, enabled } : server)),
        skillConfig(data.skills),
        p.saved,
      )
    })
  }

  function removeServer(index: number) {
    const target = data?.servers[index]
    if (!target || !window.confirm(p.confirmDeleteServer(target.name))) return
    void change(async () => {
      await commit(
        data.servers.filter((_, current) => current !== index),
        skillConfig(data.skills),
        p.saved,
      )
    })
  }

  function toggleSkill(index: number, enabled: boolean) {
    if (!data) return
    void change(async () => {
      await commit(
        data.servers,
        skillConfig(data.skills).map((skill, current) => (current === index ? { ...skill, enabled } : skill)),
        p.saved,
      )
    })
  }

  function removeSkill(index: number) {
    const target = data?.skills[index]
    if (!target || !window.confirm(p.confirmDeleteSkill(target.name))) return
    void change(async () => {
      await commit(
        data.servers,
        skillConfig(data.skills).filter((_, current) => current !== index),
        p.saved,
      )
    })
  }

  return (
    <section className="settings-form column extensions-settings" aria-label={p.title}>
      <p className="extensions-help">{p.help}</p>
      {error && (
        <div role="alert" className="notice">
          {noticeText(t, errorMessage(error))}
          <button type="button" onClick={() => void refetch()}>
            {t.retry}
          </button>
        </div>
      )}
      {failure && (
        <div role="alert" className="notice">
          {noticeText(t, failure)}
          <button
            type="button"
            onClick={() => {
              setFailure('')
              void refetch()
            }}
          >
            {p.reload}
          </button>
        </div>
      )}
      {!data && !error && (
        <p role="status" className="muted">
          {t.loading}
        </p>
      )}
      {data && (
        <>
          <fieldset disabled={saving}>
            <legend>{p.servers}</legend>
            <div className="provider-intro">
              <p>{p.serversHelp}</p>
              <button type="button" className="save" onClick={() => setServerDialog({})}>
                {p.addServer}
              </button>
            </div>
            {data.servers.length === 0 && <p className="muted">{p.noServers}</p>}
            {data.servers.map((server, index) => (
              <section
                key={server.name}
                aria-label={server.name}
                className="extension-item"
                data-enabled={server.enabled}
              >
                <div className="extension-info">
                  <strong>{server.name}</strong>
                  <div className="extension-meta">
                    {server.transport === 'stdio'
                      ? `${p.stdio} · ${server.command}${server.args.length ? ` ${server.args.join(' ')}` : ''}`
                      : `${p.http} · ${server.url}${server.bearerEnv ? ` · ${server.bearerEnv}` : ''}`}
                  </div>
                </div>
                <div className="setup-card-actions">
                  <label className="extension-switch">
                    <input
                      type="checkbox"
                      checked={server.enabled}
                      onChange={(event) => toggleServer(index, event.target.checked)}
                    />
                    {p.enabled}
                  </label>
                  <button type="button" onClick={() => setServerDialog({ index, server })}>
                    {p.edit}
                  </button>
                  <button type="button" onClick={() => removeServer(index)}>
                    {p.remove}
                  </button>
                </div>
              </section>
            ))}
          </fieldset>
          <fieldset disabled={saving}>
            <legend>{p.skills}</legend>
            <div className="provider-intro">
              <p>{p.skillsHelp}</p>
              <button type="button" className="save" onClick={() => setSkillDialog({})}>
                {p.importSkill}
              </button>
            </div>
            {data.skills.length === 0 && <p className="muted">{p.noSkills}</p>}
            {data.skills.map((skill, index) => (
              <section key={skill.name} aria-label={skill.name} className="extension-item" data-enabled={skill.enabled}>
                <div className="extension-info">
                  <strong>{skill.name}</strong>
                  <div className="extension-meta">{skill.description}</div>
                </div>
                <div className="setup-card-actions">
                  <label className="extension-switch">
                    <input
                      type="checkbox"
                      checked={skill.enabled}
                      onChange={(event) => toggleSkill(index, event.target.checked)}
                    />
                    {p.enabled}
                  </label>
                  <button type="button" onClick={() => setSkillDialog({ index, skill })}>
                    {p.edit}
                  </button>
                  <button type="button" onClick={() => removeSkill(index)}>
                    {p.remove}
                  </button>
                </div>
              </section>
            ))}
          </fieldset>
        </>
      )}
      {serverDialog && (
        <ServerDialog
          key={serverDialog.index ?? 'new-server'}
          server={serverDialog.server}
          onClose={() => setServerDialog(undefined)}
          onSave={saveServer}
        />
      )}
      {skillDialog && (
        <SkillDialog
          key={skillDialog.index ?? 'new-skill'}
          skill={skillDialog.skill}
          onClose={() => setSkillDialog(undefined)}
          onSave={saveSkill}
        />
      )}
      <Toasts message={toast} dismiss={setToast} />
    </section>
  )
}

function ServerDialog({
  server,
  onClose,
  onSave,
}: {
  server?: McpServer
  onClose(): void
  onSave(server: McpServer): Promise<void>
}) {
  const t = useMessages()
  const p = extensionMessages[useContext(Language)]
  const dialog = useRef<HTMLDialogElement>(null)
  const [name, setName] = useState(server?.name ?? '')
  const [transport, setTransport] = useState<McpServer['transport']>(server?.transport ?? 'stdio')
  const [command, setCommand] = useState(server?.transport === 'stdio' ? server.command : '')
  const [args, setArgs] = useState(server?.transport === 'stdio' ? server.args.join('\n') : '')
  const [env, setEnv] = useState(server?.transport === 'stdio' ? server.env.join('\n') : '')
  const [url, setUrl] = useState(server?.transport === 'http' ? server.url : '')
  const [bearerEnv, setBearerEnv] = useState(server?.transport === 'http' ? (server.bearerEnv ?? '') : '')
  const [enabled, setEnabled] = useState(server?.enabled ?? true)
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const [error, setError] = useState<Notice>('')
  const [tested, setTested] = useState<string[]>()
  const title = server ? p.editServer : p.addServer
  useEffect(() => {
    dialog.current?.showModal()
  }, [])

  function reset() {
    setError('')
    setTested(undefined)
  }

  function parse() {
    const candidate =
      transport === 'stdio'
        ? {
            name: name.trim(),
            enabled,
            transport: 'stdio' as const,
            command: command.trim(),
            args: lines(args),
            env: lines(env),
          }
        : {
            name: name.trim(),
            enabled,
            transport: 'http' as const,
            url: url.trim(),
            ...(bearerEnv.trim() ? { bearerEnv: bearerEnv.trim() } : {}),
          }
    return mcpServerSchema.safeParse(candidate)
  }

  async function test() {
    const parsed = parse()
    if (!parsed.success) return setError(p.invalidServer)
    setTesting(true)
    reset()
    try {
      const result = await apiFetch('/api/extensions/test', mcpTestSchema, {
        method: 'POST',
        body: JSON.stringify(parsed.data),
      })
      setTested(result.tools)
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      setTesting(false)
    }
  }

  async function submit() {
    const parsed = parse()
    if (!parsed.success) return setError(p.invalidServer)
    setSaving(true)
    reset()
    try {
      await onSave(parsed.data)
      dialog.current?.close()
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      setSaving(false)
    }
  }

  const busy = saving || testing
  return (
    <dialog
      ref={dialog}
      className="setup-dialog settings-form extension-dialog"
      aria-label={title}
      onClose={onClose}
      onCancel={(event) => {
        if (busy) event.preventDefault()
      }}
    >
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault()
          void submit()
        }}
      >
        <fieldset disabled={busy}>
          <legend>{title}</legend>
          <div className="field-pair">
            <label>
              {p.serverName}
              <input
                required
                readOnly={!!server}
                value={name}
                onChange={(event) => {
                  setName(event.target.value)
                  reset()
                }}
                placeholder="docs"
                autoComplete="off"
                spellCheck={false}
              />
            </label>
            <label>
              {p.transport}
              <select
                value={transport}
                onChange={(event) => {
                  setTransport(event.target.value === 'http' ? 'http' : 'stdio')
                  reset()
                }}
              >
                <option value="stdio">{p.stdio}</option>
                <option value="http">{p.http}</option>
              </select>
            </label>
          </div>
          {transport === 'stdio' ? (
            <>
              <label>
                {p.command}
                <input
                  required
                  value={command}
                  onChange={(event) => {
                    setCommand(event.target.value)
                    reset()
                  }}
                  placeholder="npx"
                  autoComplete="off"
                  spellCheck={false}
                />
              </label>
              <label>
                {p.args}
                <textarea
                  rows={3}
                  value={args}
                  onChange={(event) => {
                    setArgs(event.target.value)
                    reset()
                  }}
                  placeholder={'-y\n@modelcontextprotocol/server-filesystem\n/path'}
                  spellCheck={false}
                />
              </label>
              <label>
                {p.env}
                <textarea
                  rows={2}
                  value={env}
                  onChange={(event) => {
                    setEnv(event.target.value)
                    reset()
                  }}
                  placeholder="GITHUB_TOKEN"
                  spellCheck={false}
                />
              </label>
            </>
          ) : (
            <>
              <label>
                {p.url}
                <input
                  type="url"
                  required
                  value={url}
                  onChange={(event) => {
                    setUrl(event.target.value)
                    reset()
                  }}
                  placeholder="https://example.org/mcp"
                  autoComplete="off"
                  spellCheck={false}
                />
              </label>
              <label>
                {p.bearerEnv}
                <input
                  value={bearerEnv}
                  onChange={(event) => {
                    setBearerEnv(event.target.value)
                    reset()
                  }}
                  placeholder="MCP_TOKEN"
                  autoComplete="off"
                  spellCheck={false}
                />
              </label>
              <p>{p.bearerHelp}</p>
            </>
          )}
          <label className="compatible">
            <input
              type="checkbox"
              checked={enabled}
              onChange={(event) => {
                setEnabled(event.target.checked)
                reset()
              }}
            />
            {p.enabled}
          </label>
          {tested && (
            <div role="status" className="extension-tools">
              {tested.length ? (
                <>
                  <span>{p.toolsFound(tested.length)}</span>
                  <ul>
                    {tested.map((tool) => (
                      <li key={tool}>
                        <code>{tool}</code>
                      </li>
                    ))}
                  </ul>
                </>
              ) : (
                <span>{p.noTools}</span>
              )}
            </div>
          )}
          {error && (
            <p role="alert" className="danger">
              {noticeText(t, error)}
            </p>
          )}
        </fieldset>
        <div className="form-actions">
          <button type="button" disabled={busy} onClick={() => void test()}>
            {testing ? p.testing : p.test}
          </button>
          <button type="button" disabled={busy} onClick={() => dialog.current?.close()}>
            {t.cancel}
          </button>
          <button className="save" type="submit" disabled={busy}>
            {saving ? p.saving : p.save}
          </button>
        </div>
      </form>
    </dialog>
  )
}

function SkillDialog({
  skill,
  onClose,
  onSave,
}: {
  skill?: Skill
  onClose(): void
  onSave(source: string): Promise<void>
}) {
  const t = useMessages()
  const p = extensionMessages[useContext(Language)]
  const dialog = useRef<HTMLDialogElement>(null)
  const [source, setSource] = useState(skill?.source ?? '')
  const [fileName, setFileName] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<Notice>('')
  const title = skill ? p.editSkill : p.importSkill
  useEffect(() => {
    dialog.current?.showModal()
  }, [])

  async function loadFile(file: File | undefined) {
    if (!file) return
    setError('')
    setFileName(file.name)
    try {
      const text = await file.text()
      if (text.length > MAX_SKILL) return setError(p.skillTooLarge)
      setSource(text)
    } catch {
      setError(p.invalidSkill)
    }
  }

  async function submit() {
    if (source.length > MAX_SKILL) return setError(p.skillTooLarge)
    if (!/^\uFEFF?---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*\r?\n\s*\S/.test(source)) return setError(p.invalidSkill)
    setSaving(true)
    setError('')
    try {
      await onSave(source)
      dialog.current?.close()
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      setSaving(false)
    }
  }

  return (
    <dialog
      ref={dialog}
      className="setup-dialog settings-form extension-dialog"
      aria-label={title}
      onClose={onClose}
      onCancel={(event) => {
        if (saving) event.preventDefault()
      }}
    >
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault()
          void submit()
        }}
      >
        <fieldset disabled={saving}>
          <legend>{title}</legend>
          <label>
            {p.chooseFile}
            <input
              type="file"
              accept=".md,.markdown,text/markdown,text/plain"
              onChange={(event) => void loadFile(event.target.files?.[0])}
            />
          </label>
          {fileName && <small>{fileName}</small>}
          <label>
            {p.skillSource}
            <textarea
              rows={12}
              required
              maxLength={MAX_SKILL}
              value={source}
              onChange={(event) => {
                setSource(event.target.value)
                setError('')
              }}
              placeholder={p.skillExample}
              spellCheck={false}
            />
          </label>
          {error && (
            <p role="alert" className="danger">
              {noticeText(t, error)}
            </p>
          )}
        </fieldset>
        <div className="form-actions">
          <button type="button" disabled={saving} onClick={() => dialog.current?.close()}>
            {t.cancel}
          </button>
          <button className="save" type="submit" disabled={saving}>
            {saving ? p.saving : p.save}
          </button>
        </div>
      </form>
    </dialog>
  )
}
