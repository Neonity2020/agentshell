import { describe, expect, test } from 'bun:test'
import { bootstrapToken, TOKEN_STORAGE_KEY } from '../../src/lib/token'

function memoryStorage(initial: Record<string, string> = {}) {
  const items = new Map(Object.entries(initial))
  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
  }
}

describe('bootstrapToken', () => {
  test('takes the token from the URL, stores it and cleans the address bar', () => {
    const storage = memoryStorage()
    const replaced: string[] = []
    const url = new URL('http://127.0.0.1:53123/s/abc?token=secret&tab=files#top')
    const token = bootstrapToken(url, storage, (href) => replaced.push(href))
    expect(token).toBe('secret')
    expect(storage.getItem(TOKEN_STORAGE_KEY)).toBe('secret')
    expect(replaced).toEqual(['/s/abc?tab=files#top'])
  })

  test('falls back to storage when the URL carries no token', () => {
    const storage = memoryStorage({ [TOKEN_STORAGE_KEY]: 'kept' })
    const replaced: string[] = []
    const token = bootstrapToken(new URL('http://127.0.0.1:53123/'), storage, (href) => replaced.push(href))
    expect(token).toBe('kept')
    expect(replaced).toEqual([])
  })

  test('returns null when there is no token anywhere', () => {
    expect(bootstrapToken(new URL('http://127.0.0.1:53123/'), memoryStorage(), () => {})).toBeNull()
  })
})
