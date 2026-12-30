import type { SessionOpen, SessionState } from '../../src/shared/protocol'

const meta = {
  id: '20261230-104500-abcdef',
  cwd: '/work',
  title: 'Example',
  createdAt: 1,
  updatedAt: 2,
  turn: 0,
  busy: false,
  model: { provider: 'fake', id: 'scripted' },
}
export const state: SessionState = {
  ...meta,
  approvalMode: 'ask',
  stopping: false,
  undoAvailable: false,
  phase: 'idle',
  usage: { inputTokens: 0, outputTokens: 0, cachedTokens: 0, costUsd: 0 },
  context: { usedTokens: 0, windowTokens: 200000 },
  pendingApproval: null,
  queued: [],
  followups: [],
  retry: null,
  lastError: null,
}
export const snapshot: SessionOpen = {
  state,
  session: { ...meta, contextUsed: 0, contextWindow: 200000, costUsd: 0 },
  history: [],
  seq: 5,
}

// Bun adds preconnect to fetch. The SPA uses only its browser call signature.
export const web: { fetch(...args: Parameters<typeof fetch>): Promise<Response> } = globalThis
