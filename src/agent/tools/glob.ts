import { stat } from 'node:fs/promises'
import { relative, sep } from 'node:path'
import { z } from 'zod'
import type { ToolDef } from '../types'
import { pathSchema, toolPath, walk } from './files'

const schema = z.strictObject({ pattern: z.string().min(1), path: pathSchema.optional() })
export const glob: ToolDef<z.infer<typeof schema>> = {
  name: 'glob',
  description: 'Find matching files under path, most recently modified first (up to 200).',
  schema,
  readOnly: true,
  async execute({ pattern, path = '.' }, ctx) {
    const base = await toolPath(ctx, path)
    const matcher = new Bun.Glob(pattern)
    const matches: { name: string; mtime: number }[] = []
    for await (const file of walk(base, ctx.signal)) {
      if (matcher.match(relative(base, file)))
        matches.push({ name: relative(ctx.cwd, file).split(sep).join('/'), mtime: (await stat(file)).mtimeMs })
    }
    matches.sort((a, b) => b.mtime - a.mtime || a.name.localeCompare(b.name))
    return {
      output: matches
        .slice(0, 200)
        .map((m) => m.name)
        .join('\n'),
    }
  },
}
