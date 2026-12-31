import { useQuery } from '@tanstack/react-query'
import { memo, useState } from 'react'
import { apiRequest, errorMessage } from '../../lib/api'
import { useMessages } from '../../lib/i18n'
import { noticeText } from '../../lib/messages'

export const Diff = memo(function Diff({ id, path, file }: { id: string; path: string; file: string }) {
  const t = useMessages()
  const [split, setSplit] = useState(false)
  const [wrap, setWrap] = useState(false)
  const { data, error, isLoading } = useQuery({
    queryKey: ['workspace', id, 'diff', file],
    queryFn: async ({ signal }) =>
      (await apiRequest(`${path}/diff?${new URLSearchParams({ path: file })}`, { signal })).text(),
    retry: false,
    gcTime: 0,
  })
  if (error)
    return (
      <p role="alert" className="danger">
        {noticeText(t, errorMessage(error))}
      </p>
    )
  if (isLoading) return <p className="muted">{t.loadingDiff}</p>
  return (
    <>
      <div className="changes-toolbar">
        <span>{split ? t.beforeAfter : t.unifiedDiff}</span>
        <button type="button" aria-pressed={split} onClick={() => setSplit(!split)}>
          {t.split}
        </button>
        <button type="button" aria-pressed={wrap} onClick={() => setWrap(!wrap)}>
          {t.wrap}
        </button>
      </div>
      <pre className={`diff${split ? ' split' : ''}${wrap ? ' wrap' : ''}`}>
        {diffRows(data ?? '', split).map(({ offset, left, right }) => (
          <span key={offset} className={right === undefined ? 'full' : 'pair'}>
            <span className={color(left)}>{left}</span>
            {right !== undefined && <span className={color(right)}>{right}</span>}
          </span>
        ))}
      </pre>
    </>
  )
})

function color(line: string) {
  return line.startsWith('+') ? 'added' : line.startsWith('-') ? 'removed' : line.startsWith('@@') ? 'hunk' : ''
}

interface Row {
  offset: number
  left: string
  right?: string
}

export function diffRows(text: string, split: boolean) {
  const rows: Row[] = []
  let inHunk = false
  let unpaired = 0
  let lastSide = ''
  for (const { 0: line, index: offset } of text.matchAll(/[^\n]*\n|[^\n]+$/g)) {
    const sign = line[0]
    if (!split || !inHunk || line.startsWith('@@')) {
      if (line.startsWith('@@')) inHunk = true
      rows.push({ offset, left: line })
      unpaired = rows.length
    } else if (sign === '-') {
      rows.push({ offset, left: line, right: '' })
    } else if (sign === '+') {
      const row = rows[unpaired++]
      if (row) row.right = line
      else rows.push({ offset, left: '', right: line })
    } else if (sign === '\\') {
      // Git's missing-newline marker belongs to the preceding line on its own side.
      const row = lastSide === '+' ? rows[unpaired - 1] : rows.at(-1)
      if (row && lastSide !== '+') row.left += line
      if (row && lastSide !== '-') row.right += line
      continue
    } else {
      rows.push({ offset, left: line, right: line })
      unpaired = rows.length
    }
    lastSide = sign ?? ''
  }
  return rows
}
