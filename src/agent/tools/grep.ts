import { readFile } from 'node:fs/promises'
import { basename, relative, sep } from 'node:path'
import { z } from 'zod'
import type { ToolContext, ToolDef } from '../types'
import { pathSchema, toolPath, walk } from './files'

const posixRelative = (from: string, to: string) => relative(from, to).split(sep).join('/')

const schema = z.strictObject({
  pattern: z.string().min(1),
  path: pathSchema.optional(),
  glob: z.string().optional(),
  ignoreCase: z.boolean().optional(),
  contextLines: z.int().min(0).max(3).optional(),
  maxResults: z.int().positive().max(500).optional(),
})
type Input = z.infer<typeof schema>
const record = z.object({
  type: z.enum(['match', 'context']),
  data: z.object({
    path: z.object({ text: z.string() }),
    line_number: z.int(),
    lines: z.object({ text: z.string() }),
  }),
})

async function ripgrep(rg: string, base: string, input: Input, ctx: ToolContext) {
  const args = [rg, '--no-config', '--json', '--hidden', '--no-ignore', '-C', String(input.contextLines ?? 0)]
  if (input.ignoreCase) args.push('-i')
  if (input.glob) args.push('-g', input.glob)
  args.push('-g', '!**/.git/**', '-g', '!**/node_modules/**', '--', input.pattern, base)
  const proc = Bun.spawn(args, { cwd: ctx.cwd, stdout: 'pipe', stderr: 'pipe', signal: ctx.signal })
  const errors = new Response(proc.stderr).text()
  const lines: string[] = []
  const limit = input.maxResults ?? 100
  let count = 0
  let lastMatch: { file: string; end: number } | undefined
  let buffer = ''
  try {
    for await (const chunk of proc.stdout.pipeThrough(new TextDecoderStream())) {
      const records = (buffer + chunk).split('\n')
      buffer = records.pop() ?? ''
      for (const line of records) {
        const parsed = record.safeParse(JSON.parse(line))
        if (!parsed.success) continue
        const { type, data } = parsed.data
        if (lastMatch && (data.path.text !== lastMatch.file || data.line_number > lastMatch.end)) return lines
        if (type === 'match' && ++count === limit) {
          lastMatch = { file: data.path.text, end: data.line_number + (input.contextLines ?? 0) }
        }
        lines.push(
          `${posixRelative(ctx.cwd, data.path.text)}:${data.line_number}: ${data.lines.text.replace(/\r?\n$/, '')}`,
        )
      }
    }
    if ((await proc.exited) > 1) throw new Error((await errors).trim() || 'rg failed')
    return lines
  } finally {
    if (proc.exitCode === null) proc.kill()
    await Promise.all([proc.exited, errors])
  }
}

async function fallback(base: string, input: Input, ctx: ToolContext) {
  const pattern = new RegExp(input.pattern, input.ignoreCase ? 'i' : '')
  const glob = input.glob ? new Bun.Glob(input.glob) : null
  const result: string[] = []
  let count = 0
  const context = input.contextLines ?? 0
  for await (const file of walk(base, ctx.signal)) {
    if (glob && !glob.match(relative(base, file)) && !glob.match(basename(file))) continue
    const data = await readFile(file)
    if (data.includes(0)) continue
    const lines = data.toString().split(/\r?\n/)
    if (lines.at(-1) === '') lines.pop()
    let next = 0
    for (const [i, line] of lines.entries()) {
      if (!pattern.test(line)) continue
      for (let j = Math.max(next, i - context); j <= Math.min(lines.length - 1, i + context); j++) {
        result.push(`${posixRelative(ctx.cwd, file)}:${j + 1}: ${lines[j]}`)
      }
      next = i + context + 1
      if (++count >= (input.maxResults ?? 100)) return result
    }
  }
  return result
}

export const grep: ToolDef<Input> = {
  name: 'grep',
  description:
    'Search file contents by regular expression, optionally filtered by glob. Returns path, line number and text.',
  schema,
  readOnly: true,
  async execute(input, ctx) {
    const base = await toolPath(ctx, input.path ?? '.')
    const rg = Bun.which('rg', { PATH: process.env.PATH })
    const lines = rg ? await ripgrep(rg, base, input, ctx) : await fallback(base, input, ctx)
    return { output: lines.join('\n') || 'No matches.' }
  },
}
