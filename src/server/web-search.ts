import { join } from 'node:path'
import { z } from 'zod'
import {
  type SearchProvider,
  searchKeySchema,
  searchProviderSchema,
  type WebSearchSettings,
  type WebSearchUpdate,
} from '../shared/protocol'
import { readPrivateJson, writeFileAtomic } from './fs'
import { ApiError } from './http'

const schema = z.strictObject({
  provider: searchProviderSchema.nullable(),
  keys: z.partialRecord(searchProviderSchema, searchKeySchema),
})
type Config = z.infer<typeof schema>

export function readWebSearch(home: string): Config {
  try {
    return schema.parse(readPrivateJson(join(home, 'web-search.json')))
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return { provider: null, keys: {} }
    throw new ApiError('conflict', 'Expected a valid, private web-search.json file.')
  }
}

function envKey(provider: SearchProvider) {
  const value = provider === 'tavily' ? process.env.TAVILY_API_KEY : process.env.EXA_API_KEY
  return searchKeySchema.safeParse(value).data
}

export function searchKey(config: Config, provider: SearchProvider) {
  return envKey(provider) ?? config.keys[provider]
}

export function searchView({ provider, keys }: Config): WebSearchSettings {
  const credentials: WebSearchSettings['credentials'] = {}
  const saved: SearchProvider[] = []
  for (const name of searchProviderSchema.options) {
    if (keys[name]) saved.push(name)
    if (envKey(name)) credentials[name] = 'env'
    else if (keys[name]) credentials[name] = 'file'
  }
  return { provider: provider && credentials[provider] ? provider : null, credentials, saved }
}

export async function saveWebSearch(home: string, update: WebSearchUpdate) {
  const config = readWebSearch(home)
  if (update.action === 'disable') config.provider = null
  else {
    const { provider } = update
    if (update.action === 'remove') {
      delete config.keys[provider]
      if (config.provider === provider && !envKey(provider)) config.provider = null
    } else {
      if (update.apiKey) {
        if (envKey(provider)) throw new ApiError('conflict', 'An environment variable supplies this search key.')
        config.keys[provider] = update.apiKey
      }
      if (!searchKey(config, provider)) throw new ApiError('bad_request', 'Enter a search API key.')
      config.provider = provider
    }
  }
  await writeFileAtomic(join(home, 'web-search.json'), `${JSON.stringify(config, null, 2)}\n`, 0o600)
  return config
}
