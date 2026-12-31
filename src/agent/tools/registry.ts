import { z } from 'zod'
import type { ToolDef, ToolJsonSchema } from '../types'
import { bash } from './bash'
import { edit } from './edit'
import { glob } from './glob'
import { grep } from './grep'
import { read } from './read'
import { write } from './write'

export const TOOLS: ToolDef[] = [read, write, edit, bash, glob, grep]

export function toolJsonSchemas(tools: ToolDef[]): ToolJsonSchema[] {
  return tools.map(({ schema, name, description, parameters }) => ({
    type: 'function',
    name,
    description,
    parameters: parameters ?? z.toJSONSchema(schema, { io: 'input' }),
  }))
}
