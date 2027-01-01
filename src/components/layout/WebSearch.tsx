import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useContext, useRef, useState } from 'react'
import { apiFetch, errorMessage } from '../../lib/api'
import { Language, useMessages } from '../../lib/i18n'
import { noticeText } from '../../lib/messages'
import {
  type SearchProvider,
  searchKeySchema,
  searchNames,
  searchProviderSchema,
  type WebSearchUpdate,
  webSearchSettingsSchema,
} from '../../shared/protocol'

const copy = {
  en: {
    title: 'Web search',
    help: 'Search queries go to the selected provider and may incur charges. Ask mode requires approval for each search. Changes apply on the next turn.',
    off: 'Search is off',
    active: 'Active provider',
    provider: 'Search provider',
    key: 'API key',
    saved: 'Saved locally',
    keep: 'Leave blank to keep the saved key',
    enable: 'Save and enable',
    update: 'Update search key',
    disable: 'Turn off search',
    remove: 'Remove saved key',
    invalid: 'Enter a valid API key without spaces.',
    done: 'Search settings saved',
    env: (name: string) => `Using ${name} from the environment. A saved key takes effect after the variable is unset.`,
  },
  'zh-CN': {
    title: '联网搜索',
    help: '搜索词会发送给所选服务商，可能产生费用。手动审批模式下，每次搜索都需确认。更改从下一轮对话生效。',
    off: '联网搜索已关闭',
    active: '当前服务',
    provider: '搜索服务商',
    key: 'API 密钥',
    saved: '已保存在本机',
    keep: '留空以继续使用已保存的密钥',
    enable: '保存并启用',
    update: '更新搜索密钥',
    disable: '关闭联网搜索',
    remove: '移除已保存的密钥',
    invalid: '请输入不含空格的有效 API 密钥。',
    done: '搜索设置已保存',
    env: (name: string) => `正在使用环境变量 ${name}，取消该变量后才会使用已保存的密钥。`,
  },
}

const path = '/api/settings/web-search'
const queryKey = ['web-search']

export function WebSearchSettings() {
  const t = useMessages()
  const p = copy[useContext(Language)]
  const cache = useQueryClient()
  const { data, error, refetch } = useQuery({
    queryKey,
    queryFn: ({ signal }) => apiFetch(path, webSearchSettingsSchema, { signal }),
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
  })
  const [selected, setSelected] = useState<SearchProvider>()
  const [status, setStatus] = useState<'idle' | 'saving' | 'invalid' | 'done'>('idle')
  const [failure, setFailure] = useState<unknown>()
  const key = useRef<HTMLInputElement>(null)
  const provider = selected ?? data?.provider ?? 'tavily'
  const source = data?.credentials[provider]
  const busy = status === 'saving'

  async function save(update: WebSearchUpdate) {
    setFailure(undefined)
    setStatus('saving')
    try {
      const next = await apiFetch(path, webSearchSettingsSchema, { method: 'PUT', body: JSON.stringify(update) })
      cache.setQueryData(queryKey, next)
      if (key.current) key.current.value = ''
      setStatus('done')
    } catch (cause) {
      setFailure(cause)
      setStatus('idle')
    }
  }

  return (
    <form
      className="settings-form column web-search-settings"
      onSubmit={(event) => {
        event.preventDefault()
        const apiKey = key.current?.value.trim() || undefined
        if ((!source || apiKey) && !searchKeySchema.safeParse(apiKey).success) return setStatus('invalid')
        void save({ action: 'enable', provider, apiKey })
      }}
    >
      <fieldset disabled={busy}>
        <legend>{p.title}</legend>
        <p>{p.help}</p>
        {data && (
          <>
            <div
              className="credential-status"
              data-source={data.provider ? data.credentials[data.provider] : undefined}
            >
              <strong className="credential-source" aria-live="polite">
                {data.provider ? `${p.active} · ${searchNames[data.provider]}` : p.off}
              </strong>
              {data.provider && (
                <button type="button" onClick={() => void save({ action: 'disable' })}>
                  {p.disable}
                </button>
              )}
            </div>
            <div className="field-pair">
              <label>
                {p.provider}
                <select
                  value={provider}
                  onChange={(event) => {
                    setSelected(searchProviderSchema.parse(event.target.value))
                    setStatus('idle')
                    setFailure(undefined)
                  }}
                >
                  {searchProviderSchema.options.map((id) => (
                    <option key={id} value={id}>
                      {searchNames[id]}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                {searchNames[provider]} {p.key}
                <input
                  key={provider}
                  ref={key}
                  type="password"
                  autoComplete="new-password"
                  spellCheck={false}
                  maxLength={512}
                  placeholder={source === 'env' ? `${provider.toUpperCase()}_API_KEY` : source ? p.keep : p.key}
                  onChange={() => {
                    setStatus('idle')
                    setFailure(undefined)
                  }}
                />
              </label>
            </div>
            <div className="form-actions">
              <span className="muted">
                {source === 'env' ? p.env(`${provider.toUpperCase()}_API_KEY`) : source ? p.saved : t.noKey}
              </span>
              {data.saved.includes(provider) && (
                <button type="button" onClick={() => void save({ action: 'remove', provider })}>
                  {p.remove}
                </button>
              )}
              <button type="submit" className="save">
                {busy ? t.saving : data.provider === provider ? p.update : p.enable}
              </button>
            </div>
          </>
        )}
        {status === 'done' && <p role="status">{p.done}</p>}
        {status === 'invalid' && (
          <p role="alert" className="danger">
            {p.invalid}
          </p>
        )}
        {!!(error || failure) && (
          <p role="alert" className="danger">
            {noticeText(t, errorMessage(error || failure))}
            {error && (
              <button type="button" onClick={() => void refetch()}>
                {t.retry}
              </button>
            )}
          </p>
        )}
      </fieldset>
    </form>
  )
}
