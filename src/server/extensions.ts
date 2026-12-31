import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { type Extensions, type ExtensionUpdate, extensionConfigSchema, skillMetadataSchema } from '../shared/protocol'
import { readPrivateJson, writeFileAtomic } from './fs'
import { ApiError } from './http'

function metadata(source: string) {
  const match = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*\r?\n([\s\S]*)$/.exec(source)
  try {
    if (match?.[1] && match[2]?.trim()) return skillMetadataSchema.parse(Bun.YAML.parse(match[1]))
  } catch {
    // YAML errors can contain excerpts from an imported document.
  }
  throw new ApiError('bad_request', 'Invalid SKILL.md. Provide YAML name and description followed by instructions.')
}

function view(input: unknown): Extensions {
  const config = extensionConfigSchema.parse(input)
  const skills = config.skills.map((skill) => ({ ...skill, ...metadata(skill.source) }))
  for (const entries of [config.servers, skills]) {
    if (new Set(entries.map(({ name }) => name.toLowerCase())).size !== entries.length)
      throw new ApiError('conflict', 'Duplicate server or skill name.')
  }
  const revision = createHash('sha256').update(JSON.stringify(config)).digest('hex')
  return { revision, servers: config.servers, skills }
}

export function readExtensions(home: string) {
  try {
    return view(readPrivateJson(join(home, 'extensions.json')))
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return view({ servers: [], skills: [] })
    throw new ApiError('conflict', 'Cannot read the private extensions.json file. Check its contents and permissions.')
  }
}

export async function saveExtensions(home: string, { revision, ...config }: ExtensionUpdate) {
  if (readExtensions(home).revision !== revision)
    throw new ApiError('conflict', 'Extensions changed. Reload before saving.')
  const next = view(config)
  await writeFileAtomic(join(home, 'extensions.json'), `${JSON.stringify(config, null, 2)}\n`)
  return next
}
