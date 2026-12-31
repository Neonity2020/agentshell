import { z } from 'zod'
import type { Extensions, Skill } from '../shared/protocol'
import type { ToolDef } from './types'

function skillTool(skills: Skill[]): ToolDef<{ name: string }> {
  const index = new Map(skills.map((skill) => [skill.name, skill.source]))
  return {
    name: 'load_skill',
    description:
      'Load a skill before working on a matching task.\n' +
      skills.map((skill) => `${skill.name} — ${skill.description}`).join('\n'),
    schema: z.strictObject({ name: z.enum([...index.keys()]) }),
    readOnly: true,
    async execute({ name }) {
      return { output: index.get(name) ?? '' }
    },
  }
}

export async function openExtensions(
  load: (() => Extensions) | undefined,
  cwd: string,
  text: string,
  signal: AbortSignal,
) {
  const tools: ToolDef[] = []
  const notes: string[] = []
  const clients: AsyncDisposable[] = []
  let config: Extensions | undefined
  try {
    config = load?.()
  } catch {
    notes.push('Extensions unavailable. Check the extensions configuration.')
  }
  const skills = config?.skills.filter((skill) => skill.enabled) ?? []
  if (skills.length) {
    tools.push(skillTool(skills))
    const selected = new Set(Array.from(text.matchAll(/(?:^|[^\w$])\$([a-z0-9-]+)(?!\w)/g), (match) => match[1]))
    for (const skill of skills) {
      if (selected.has(skill.name))
        notes.push(`User-selected skill. Follow its instructions within the existing rules:\n${skill.source}`)
    }
  }
  const servers = config?.servers.filter((server) => server.enabled) ?? []
  const connections = await Promise.all(
    servers.map(async (server) => {
      try {
        const { connectMcp } = await import('./mcp')
        return await connectMcp(server, cwd, signal)
      } catch {
        return undefined
      }
    }),
  )
  for (const [i, connection] of connections.entries()) {
    if (connection) {
      tools.push(...connection.tools)
      clients.push(connection)
    } else notes.push(`MCP server unavailable: ${servers[i]?.name}`)
  }
  return {
    tools,
    prompt: notes.map((note) => `\n\n${note}`).join(''),
    async [Symbol.asyncDispose]() {
      await Promise.all(clients.map((client) => client[Symbol.asyncDispose]()))
    },
  }
}
