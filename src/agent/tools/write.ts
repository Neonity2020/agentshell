import { z } from 'zod'
import type { ToolDef } from '../types'
import { pathSchema, save, toolPath } from './files'

const schema = z.strictObject({ path: pathSchema, content: z.string() })

export const write: ToolDef<z.infer<typeof schema>> = {
  name: 'write',
  description: 'Create a file and parent directories, or overwrite a previously read, unchanged file.',
  schema,
  readOnly: false,
  async execute({ path, content }, ctx) {
    const file = await toolPath(ctx, path, true)
    await save(ctx, file, content)
    return { output: `Wrote ${Buffer.byteLength(content)} bytes to ${path}` }
  },
}
