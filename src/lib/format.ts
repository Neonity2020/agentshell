import type { ApprovalRequest, ModelRef } from '../shared/protocol'

export function tokens(value: number) {
  return value < 1000 ? String(value) : `${Math.round(value / 100) / 10}K`
}

export function modelName(model: ModelRef) {
  return `${model.provider}/${model.id}`
}

export function duration(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  if (seconds < 1) return '<1s'
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`
}

export function toolTitle({ name, input, description }: Pick<ApprovalRequest, 'name' | 'input' | 'description'>) {
  if (description) return description
  if (!input || typeof input !== 'object') return name
  if ('pattern' in input && typeof input.pattern === 'string') return `${name} ${input.pattern}`
  if ('path' in input && typeof input.path === 'string') return `${name} ${input.path}`
  return name
}

export function folder(cwd: string) {
  return cwd.split('/').at(-1) || cwd
}
