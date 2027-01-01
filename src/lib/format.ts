import type { ApprovalRequest, ModelRef } from '../shared/protocol'
import type { Messages } from './messages'

export function tokens(value: number) {
  return value < 1000 ? String(value) : `${Math.round(value / 100) / 10}K`
}

export function cost(usd: number) {
  if (usd <= 0) return '$0.00'
  return usd < 0.01 ? `$${usd.toFixed(4)}` : `$${usd.toFixed(2)}`
}

export function modelName(model: ModelRef) {
  return `${model.provider}/${model.id}`
}

export function duration(ms: number, t: Messages) {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  if (seconds < 1) return `<1${t.second}`
  return seconds < 60 ? `${seconds}${t.second}` : `${Math.floor(seconds / 60)}${t.minute} ${seconds % 60}${t.second}`
}

export function toolTitle({ name, input, description }: Pick<ApprovalRequest, 'name' | 'input' | 'description'>) {
  if (
    name === 'web_search' &&
    input &&
    typeof input === 'object' &&
    'query' in input &&
    typeof input.query === 'string'
  )
    return `${description ?? name} · ${input.query}`
  if (description) return description
  if (!input || typeof input !== 'object') return name
  if ('pattern' in input && typeof input.pattern === 'string') return `${name} ${input.pattern}`
  if ('path' in input && typeof input.path === 'string') return `${name} ${input.path}`
  return name
}

export function folder(cwd: string) {
  return cwd.split(/[\\/]/).filter(Boolean).at(-1) || cwd
}
