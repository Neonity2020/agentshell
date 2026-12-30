import { useContext, useEffect, useState } from 'react'
import Markdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { TimelineItem } from '../../lib/reducer'
import { OpenFile } from '../layout/ChangesPanel'
import { Icon } from '../layout/Icon'
import { Theme, useNow } from '../layout/Status'
import type { highlight } from './highlight'

function CodeBlock({ code, lang }: { code: string; lang: string }) {
  const theme = useContext(Theme)
  const [wrap, setWrap] = useState(false)
  const [copy, setCopy] = useState('Copy')
  const [tokens, setTokens] = useState<Awaited<ReturnType<typeof highlight>>>()
  useEffect(() => {
    if (!lang) return
    let active = true
    // Highlight stable code only. A partial fence can change on every delta.
    const timer = setTimeout(() => {
      import('./highlight')
        .then((module) => module.highlight(code, lang, theme))
        .then((lines) => {
          if (active) setTokens(lines)
        })
        .catch(() => {
          // A missing grammar or offline chunk still leaves the plain code readable.
        })
    }, 150)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [code, lang, theme])
  useEffect(() => {
    if (copy === 'Copy') return
    const timer = setTimeout(() => setCopy('Copy'), 2000)
    return () => clearTimeout(timer)
  }, [copy])
  async function copyCode() {
    try {
      await navigator.clipboard.writeText(code)
      setCopy('Copied')
    } catch {
      setCopy('Copy failed')
    }
  }
  return (
    <div className="code-block">
      <div>
        <span>{lang || 'text'}</span>
        <button type="button" aria-pressed={wrap} onClick={() => setWrap(!wrap)}>
          Wrap
        </button>
        <button type="button" onClick={copyCode}>
          <Icon name="copy" size={13} />
          {copy}
        </button>
      </div>
      <pre className={wrap ? 'wrap' : ''}>
        <code>
          {tokens
            ? tokens.flatMap((line, i) => [
                i > 0 ? '\n' : '',
                ...line.map((token) => (
                  <span key={token.offset} style={{ color: token.color }}>
                    {token.content}
                  </span>
                )),
              ])
            : code}
        </code>
      </pre>
    </div>
  )
}

function LocalFile({ href, children }: { href?: string; children: React.ReactNode }) {
  const openFile = useContext(OpenFile)
  if (!openFile || !href || /^(?:[a-z][\w+.-]*:|\/\/|#|\?)/i.test(href)) return <span>{children}</span>
  let file: string
  try {
    file = decodeURIComponent(href.split(/[?#]/)[0] ?? '')
  } catch {
    return <span>{children}</span>
  }
  return (
    <button type="button" className="file-link" title={file} onClick={() => openFile(file)}>
      {children}
    </button>
  )
}

const components: Components = {
  pre({ node, children }) {
    const code = node?.children[0]
    if (code?.type !== 'element' || code.tagName !== 'code') return <pre>{children}</pre>
    const text = code.children[0]
    const classes = code.properties.className
    const lang = Array.isArray(classes) ? String(classes[0]).replace(/^language-/, '') : ''
    if (text?.type !== 'text') return <pre>{children}</pre>
    const value = text.value.replace(/\n$/, '')
    return <CodeBlock code={value} lang={lang} key={value} />
  },
  a({ href, children }) {
    return href && /^https?:\/\//i.test(href) ? (
      <a href={href} target="_blank" rel="noreferrer">
        {children}
      </a>
    ) : (
      <LocalFile href={href}>{children}</LocalFile>
    )
  },
  img({ alt, src }) {
    return <LocalFile href={typeof src === 'string' ? src : undefined}>{alt || 'Image'}</LocalFile>
  },
}

type Assistant = Extract<TimelineItem, { kind: 'assistant' }>

function ReasoningBlock({ item }: { item: Assistant }) {
  const now = useNow(!!item.streaming && item.reasoningMs === undefined)
  const ms = item.reasoningMs ?? Math.max(0, now - item.at)
  return (
    <details className="reasoning">
      <summary>Thinking · {(ms / 1000).toFixed(1)}s</summary>
      <div>{item.reasoning}</div>
    </details>
  )
}

export function AssistantMessage({ item }: { item: Assistant }) {
  return (
    <article className="assistant" data-streaming={item.streaming || undefined}>
      {item.reasoning && <ReasoningBlock item={item} />}
      <Markdown remarkPlugins={[remarkGfm]} components={components}>
        {item.text}
      </Markdown>
      {item.streaming && <span className="cursor" />}
    </article>
  )
}
