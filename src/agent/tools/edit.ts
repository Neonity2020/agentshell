import { z } from 'zod'
import type { ToolDef } from '../types'
import { changed, pathSchema, readVersion, save, toolPath } from './files'

const schema = z.strictObject({
  path: pathSchema,
  oldText: z.string().min(1),
  newText: z.string(),
  replaceAll: z.boolean().optional(),
})

export const edit: ToolDef<z.infer<typeof schema>> = {
  name: 'edit',
  description: 'Replace exact text in a previously read file. Supply unique context or set replaceAll.',
  schema,
  readOnly: false,
  async execute({ path, oldText, newText, replaceAll }, ctx) {
    const file = await toolPath(ctx, path, true)
    const version = ctx.readRegistry.get(file)
    if (!version) throw new Error(changed)
    const current = await readVersion(file)
    if (current.version !== version) throw new Error(changed)
    const text = current.bytes.toString()
    const parts = text.split(oldText)
    const n = parts.length - 1
    if (!n) return { isError: true, output: `oldText not found\n${text.slice(0, 200)}` }
    if (n > 1 && !replaceAll) return { isError: true, output: `found ${n} matches; add context or set replaceAll` }
    await save(ctx, file, parts.join(newText))
    const first = text.slice(0, text.indexOf(oldText)).split('\n').length
    const last = text.slice(0, text.lastIndexOf(oldText) + oldText.length).split('\n').length
    const diff = [...oldText.split('\n').map((line) => `-${line}`), ...newText.split('\n').map((line) => `+${line}`)]
    return { output: [`${path} lines ${first}-${last}`, ...diff.slice(0, 19)].join('\n') }
  },
}
