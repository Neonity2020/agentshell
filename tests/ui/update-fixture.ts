import { expect } from 'bun:test'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type AvailableUpdate, UpdateError } from '../../desktop/update'

export function withTemp(run: (root: string) => Promise<void> | void) {
  const root = mkdtempSync(join(tmpdir(), 'agentshell-update-'))
  const done = async () => {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
  return Promise.resolve()
    .then(() => run(root))
    .finally(done)
}

export function sha256(data: Uint8Array | string): string {
  return createHash('sha256').update(data).digest('hex')
}

export function assetUrl(tag: string, name: string): string {
  return `https://github.com/Neonity2020/agentshell/releases/download/${tag}/${name}`
}

export function availableUpdate(data: Uint8Array, extra: Partial<AvailableUpdate> = {}): AvailableUpdate {
  const name = 'AgentShell-0.2.0-mac-arm64.zip'
  return {
    version: '0.2.0',
    tag: 'v0.2.0',
    name,
    url: assetUrl('v0.2.0', name),
    size: data.byteLength,
    sha256: sha256(data),
    ...extra,
  }
}

export async function expectUpdateError(run: () => Promise<unknown>, code: string) {
  try {
    await run()
    throw new Error(`Expected UpdateError ${code}.`)
  } catch (error) {
    expect(error).toBeInstanceOf(UpdateError)
    if (error instanceof UpdateError) expect(error.code).toBe(code)
  }
}
