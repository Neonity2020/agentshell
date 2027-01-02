import { expect, test } from 'bun:test'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup as render } from 'react-dom/server'
import { AssistantMessage } from '../../src/components/chat/AssistantMessage'
import { Composer, sendMode } from '../../src/components/chat/Composer'
import { ApprovalBar, ToolGroup } from '../../src/components/chat/Tools'
import { Transcript } from '../../src/components/chat/Transcript'
import { DEEPSEEK_CONSOLE_URL, DeepSeekSetupCard, DeepSeekSetupDialog } from '../../src/components/layout/DeepSeekSetup'
import {
  ActivityLine,
  ConnectionBanner,
  ContextMeter,
  parseTheme,
  ThemePreference,
} from '../../src/components/layout/Status'
import { cost } from '../../src/lib/format'
import { Language } from '../../src/lib/i18n'
import { initialState, type ToolItem } from '../../src/lib/reducer'
import { InterfaceSettings } from '../../src/routes/settings'
import { state } from '../lib/fixture'

test('Composer shortcuts leave newlines and IME confirmation alone', () => {
  const enter = { key: 'Enter', keyCode: 13, isComposing: false, shiftKey: false, ctrlKey: false, metaKey: false }
  expect(sendMode(enter)).toBe('steer')
  expect(sendMode({ ...enter, ctrlKey: true })).toBe('queue')
  expect(sendMode({ ...enter, metaKey: true })).toBe('queue')
  expect(sendMode({ ...enter, shiftKey: true })).toBeUndefined()
  expect(sendMode({ ...enter, isComposing: true })).toBeUndefined()
  expect(sendMode({ ...enter, keyCode: 229 })).toBeUndefined()
  expect(sendMode({ ...enter, key: 'Space' })).toBeUndefined()
})

test('Composer swaps Send for Stop and permits attachment-only re-submission', () => {
  const props = {
    draft: { text: '', images: [] },
    disabled: false,
    sending: false,
    onChange: () => {},
    onSend: () => {},
    children: null,
  }
  const idle = render(<Composer {...props} />)
  expect(idle).toContain('aria-label="Send"')
  expect(idle).toContain('disabled')
  const busy = render(<Composer {...props} onStop={() => {}} />)
  expect(busy).toContain('aria-label="Stop"')
  expect(busy).not.toContain('disabled')
  const draft = { text: '', images: [{ path: 'attachments/a.png', mediaType: 'image/png' }] }
  expect(render(<Composer {...props} draft={draft} />)).not.toContain('disabled')
  expect(render(<Composer {...props} draft={draft} disabled />)).toMatch(/class="attachment"[^>]*disabled/)
})

test('ToolGroup expands live commands and gives a collapsed failure count with exit status', () => {
  const tool: ToolItem = {
    name: 'bash',
    title: 'Run tests',
    callId: '1',
    input: { command: 'bun test' },
    startedAt: 1,
    status: 'error',
    output: 'failed',
    exitCode: 2,
  }
  const group = {
    id: 'tools',
    at: 1,
    items: [tool, { ...tool, callId: '2', status: 'ok', exitCode: 0 } satisfies ToolItem],
  }
  const live = render(<ToolGroup group={{ ...group, kind: 'tools', live: true }} />)
  expect(live).toContain('Running… Run tests')
  expect(live).toContain('open=')
  const done = render(<ToolGroup group={{ ...group, kind: 'tools', live: false }} />)
  expect(done).toContain('Ran 2 commands')
  expect(done).toContain('1 failed')
  expect(done).toContain('exit 2')
  expect(done).not.toContain('class="tools" open')
  const denied = { ...tool, status: 'denied', output: '' } satisfies ToolItem
  const zh = render(
    <Language.Provider value="zh-CN">
      <ToolGroup group={{ ...group, kind: 'tools', live: false, items: [denied, tool] }} />
    </Language.Provider>,
  )
  expect(zh).toContain('已执行 2 条命令')
  expect(zh).toContain('用户已拒绝')
  expect(zh).toContain('退出码 2')
  expect(zh).toContain('<pre>failed</pre>')
})

test('ApprovalBar shows full arguments and an opt-in session permission', () => {
  const request = { name: 'bash', input: { command: 'echo "<html>"' }, callId: 'a', description: 'Print markup', at: 1 }
  const html = render(<ApprovalBar request={request} disabled={false} decide={() => {}} />)
  expect(html).toContain('Print markup')
  expect(html).toContain('&lt;html&gt;')
  expect(html).toContain('in a sandbox by default')
  expect(html).toContain('In full mode')
  expect(html).toContain('without a sandbox')
  expect(html).toContain('Always allow this tool in this session')
  expect(html).not.toContain('checked')
  expect(html).toContain('>Deny<')
  expect(html).toContain('>Allow<')
  const chinese = render(
    <Language.Provider value="zh-CN">
      <ApprovalBar request={request} disabled={false} decide={() => {}} />
    </Language.Provider>,
  )
  expect(chinese).toContain('允许执行 bash 吗？')
  expect(chinese).toContain('默认在沙箱中运行')
  expect(chinese).toContain('full 模式')
  expect(chinese).toContain('没有沙箱隔离')
  expect(chinese).toContain('Print markup')
  expect(chinese).toContain('&lt;html&gt;')
  expect(chinese).toContain('>拒绝<')
  expect(chinese).toContain('>允许<')
})

test('the same history renders localized summaries without translating the conversation', () => {
  const history = (
    <Transcript
      sessionId="example"
      pendingText=""
      reveal={() => {}}
      items={[
        { kind: 'user', id: 'u', at: 1, text: 'New session', images: 2 },
        { kind: 'divider', id: 'd', at: 2, beforeTokens: 142000, afterTokens: 19001 },
        { kind: 'assistant', id: 'a', at: 3, text: 'Settings saved' },
        { kind: 'turn_end', id: 'e', at: 4, status: 'done', durationMs: 62000, commands: 2, failures: 1 },
      ]}
    />
  )
  const en = render(history)
  const zh = render(<Language.Provider value="zh-CN">{history}</Language.Provider>)
  expect(en).toContain('Context compacted · 142K → 19K tokens')
  expect(en).toContain('Completed in 1m 2s · 2 commands · 1 failed')
  expect(zh).toContain('上下文已压缩 · 142K → 19K tokens')
  expect(zh).toContain('已完成，用时 1 分 2 秒 · 2 条命令 · 1 条失败')
  expect(zh).toContain('New session')
  expect(zh).toContain('2 张图片')
  expect(zh).toContain('Settings saved')
})

test('connection and activity indicators disappear when live and idle', () => {
  expect(render(<ConnectionBanner connection="live" />)).toBe('')
  expect(render(<ConnectionBanner connection="reconnecting" />)).toContain('Connection interrupted')
  expect(render(<ActivityLine ui={initialState} />)).toBe('')
  const busy = { ...state, busy: true, stopping: true }
  expect(render(<ActivityLine ui={{ ...initialState, state: busy }} />)).toContain('Stopping')
})

test('GFM and code remain readable without executing HTML or loading model-supplied images', () => {
  const text = [
    '~~old~~ [docs](https://example.org) [local](./notes.md)',
    '![caption](https://example.org/pixel.png)',
    '<script>bad()</script>',
    '```js\n1 < 2\n```',
  ].join('\n\n')
  const html = render(<AssistantMessage item={{ kind: 'assistant', at: 1, id: 'a', text }} />)
  expect(html).toContain('<del>old</del>')
  expect(html).toContain('target="_blank" rel="noreferrer"')
  expect(html).toContain('1 &lt; 2')
  expect(html).toContain('Wrap')
  expect(html).toContain('Copy')
  expect(html).not.toContain('<script')
  expect(html).not.toContain('<img')
  expect(html).not.toContain('href="./')
})

test('reasoning starts collapsed and shows the duration from the event timestamps', () => {
  const html = render(
    <AssistantMessage
      item={{ kind: 'assistant', id: 'r', at: 123, reasoning: 'plan', reasoningMs: 1234, text: 'ok' }}
    />,
  )
  expect(html).toContain('<details class="reasoning"><summary>Thinking · 1.2s</summary>')
  expect(html).toContain('<div>plan</div>')
})

test('ContextMeter shows real token counts, percentage, compacted range and failure state', () => {
  const active = { ...state, context: { usedTokens: 30000, windowTokens: 200000 } }
  const html = render(
    <ContextMeter
      state={active}
      compaction={{ type: 'compaction', seq: 5, at: 20, beforeTokens: 151000, afterTokens: 30000 }}
    />,
  )
  expect(html).toContain('aria-label="Context usage"')
  expect(html).toContain('value="30000"')
  expect(html).toContain('15%')
  expect(html).toContain('151K → 30K')
  expect(html).not.toContain('class="context-cost"')
  expect(render(<ContextMeter state={{ ...state, compactionFailed: true }} />)).toContain('Compaction failed')

  expect(cost(0)).toBe('$0.00')
  expect(cost(0.0042)).toBe('$0.0042')
  expect(cost(0.126)).toBe('$0.13')
  const priced = render(<ContextMeter state={{ ...active, usage: { ...active.usage, costUsd: 0.0042 } }} />)
  expect(priced).toContain('class="context-cost">$0.0042</span>')
  expect(priced).toContain('30,000 / 200,000 tokens · $0.0042')
})

test('DeepSeek setup card and wizard steps guide users securely without echoing keys', () => {
  const card = render(<DeepSeekSetupCard onOpen={() => {}} onDismiss={() => {}} />)
  expect(card).toContain('Connect your DeepSeek API Key')
  expect(card).toContain('Set up API Key')
  expect(card).toContain('Dismiss')

  const client = new QueryClient()
  const step1 = render(
    <QueryClientProvider client={client}>
      <DeepSeekSetupDialog open initialStep={1} onClose={() => {}} />
    </QueryClientProvider>,
  )
  expect(step1).toContain(`href="${DEEPSEEK_CONSOLE_URL}"`)
  expect(step1).toContain('target="_blank" rel="noreferrer"')
  expect(step1).toContain('I have my key')
  expect(step1).toContain('aria-current="step"')

  const step2 = render(
    <QueryClientProvider client={client}>
      <DeepSeekSetupDialog open initialStep={2} source="env" onClose={() => {}} />
    </QueryClientProvider>,
  )
  expect(step2).toContain('type="password"')
  expect(step2).toContain('aria-label="Show API key"')
  expect(step2).toContain('~/.agentshell/auth.json')
  expect(step2).toContain('DEEPSEEK_API_KEY')
  expect(step2).toContain('Save API Key')
})

test('parseTheme falls back to dark and InterfaceSettings renders localized immediate controls', () => {
  expect(parseTheme('light')).toBe('light')
  expect(parseTheme('system')).toBe('system')
  expect(parseTheme('dark')).toBe('dark')
  expect(parseTheme('other')).toBe('dark')
  expect(parseTheme(null)).toBe('dark')

  const browser = render(<InterfaceSettings />)
  expect(browser).toContain('Interface')
  expect(browser).toContain('Theme')
  expect(browser).toContain('Dark')
  expect(browser).toContain('Light')
  expect(browser).toContain('System')
  expect(browser).not.toContain('Language')

  const desktopEn = render(
    <ThemePreference.Provider value={{ theme: 'light', setTheme: () => {} }}>
      <InterfaceSettings desktop />
    </ThemePreference.Provider>,
  )
  expect(desktopEn).toMatch(/<option value="light" selected="">Light<\/option>/)
  expect(desktopEn).toContain('Language')
  expect(desktopEn).toContain('English')
  expect(desktopEn).toContain('简体中文')

  const desktopZh = render(
    <Language.Provider value="zh-CN">
      <InterfaceSettings desktop />
    </Language.Provider>,
  )
  expect(desktopZh).toContain('界面')
  expect(desktopZh).toContain('主题')
  expect(desktopZh).toContain('深色')
  expect(desktopZh).toContain('浅色')
  expect(desktopZh).toContain('跟随系统')
  expect(desktopZh).toContain('语言')
  expect(desktopZh).toContain('English')
  expect(desktopZh).toContain('简体中文')
})
