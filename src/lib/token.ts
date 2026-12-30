export const TOKEN_STORAGE_KEY = 'agentshell.token'

export interface TokenStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

/**
 * The server hands the token to the browser exactly once, in the URL of its READY line. Take it from the address
 * bar, keep it in storage, and clean the address bar so the token is left neither in history nor in copied links.
 */
export function bootstrapToken(url: URL, storage: TokenStorage, replace: (href: string) => void): string | null {
  const fromUrl = url.searchParams.get('token')
  if (fromUrl !== null) {
    storage.setItem(TOKEN_STORAGE_KEY, fromUrl)
    url.searchParams.delete('token')
    replace(`${url.pathname}${url.search}${url.hash}`)
    return fromUrl
  }
  return storage.getItem(TOKEN_STORAGE_KEY)
}
