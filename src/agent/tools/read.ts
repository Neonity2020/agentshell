import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import type { ToolDef } from '../types'
import { pathSchema, readVersion, toolPath } from './files'

const schema = z.strictObject({
  path: pathSchema,
  offset: z.int().positive().optional(),
  limit: z.int().positive().max(2000).optional(),
})

export const read: ToolDef<z.infer<typeof schema>> = {
  name: 'read',
  description: 'Read a UTF-8 file with line numbers. offset starts at 1, limit defaults to 2000.',
  schema,
  readOnly: true,
  async execute({ path, offset = 1, limit = 2000 }, ctx) {
    const saved = join(ctx.sessionDir, path)
    const isOutput = /^outputs\/[\w.-]+\.txt$/.test(path) && (await Bun.file(saved).exists())
    const file = await toolPath(ctx, isOutput ? saved : path)
    const info = await stat(file)
    if (info.isDirectory())
      return { isError: true, output: `Is a directory:\n${(await readdir(file)).slice(0, 50).join('\n')}` }
    if (!info.isFile()) return { isError: true, output: 'Expected a regular file' }
    const { bytes, version } = await readVersion(file)
    if (bytes.subarray(0, 8192).includes(0)) return { isError: true, output: `binary file, ${bytes.length} bytes` }
    ctx.readRegistry.set(file, version)
    const lines = bytes.toString().replaceAll('\r\n', '\n').split('\n')
    if (lines.at(-1) === '') lines.pop()
    const start = offset - 1
    const result = lines.slice(start, start + limit).map((line, i) => `${String(offset + i).padStart(6)}\t${line}`)
    if (start + limit < lines.length) result.push('[… use offset to read more …]')
    return { output: result.join('\n') }
  },
}
