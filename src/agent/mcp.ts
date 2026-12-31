import { createHash } from 'node:crypto'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js'
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv'
import { z } from 'zod'
import type { McpServer } from '../shared/protocol'
import type { ToolDef } from './types'

function toolName(server: string, name: string) {
  const prefix = `mcp__${server}__`
  if (/^[a-zA-Z0-9_-]+$/.test(name) && prefix.length + name.length <= 64) return prefix + name
  const hash = createHash('sha256').update(name).digest('hex').slice(0, 10)
  return `${prefix + name.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 53 - prefix.length)}_${hash}`
}

export async function connectMcp(server: McpServer, cwd: string, signal: AbortSignal) {
  signal.throwIfAborted()
  const secrets: string[] = []
  function variable(key: string) {
    const value = process.env[key]
    if (!value) throw new Error('Missing MCP environment variable.')
    secrets.push(value)
    return value
  }
  const transport =
    server.transport === 'stdio'
      ? new StdioClientTransport({
          cwd,
          command: server.command,
          args: server.args,
          stderr: 'ignore',
          env: Object.fromEntries(server.env.map((key) => [key, variable(key)])),
        })
      : new StreamableHTTPClientTransport(new URL(server.url), {
          requestInit: {
            redirect: 'error',
            headers: server.bearerEnv ? { authorization: `Bearer ${variable(server.bearerEnv)}` } : {},
          },
        })
  const client = new Client({ name: 'agentshell', version: '0.1.0' })
  async function close() {
    if (transport instanceof StreamableHTTPClientTransport && transport.sessionId) {
      // A stalled DELETE must not keep the turn alive.
      await Promise.race([transport.terminateSession().catch(() => {}), Bun.sleep(1000)])
    }
    await client.close().catch(() => {})
  }
  try {
    const options = { signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]), timeout: 10000 }
    await client.connect(transport, options)
    const tools: ToolDef[] = []
    const names: string[] = []
    const validator = new AjvJsonSchemaValidator()
    let cursor: string | undefined
    for (let page = 0; ; page++) {
      if (page >= 16) throw new Error('Too many MCP pages.')
      const list = await client.listTools(cursor ? { cursor } : {}, options)
      for (const tool of list.tools) {
        const name = toolName(server.name, tool.name)
        if (tools.length >= 120 || tools.some((t) => t.name === name)) throw new Error('Invalid MCP tool list.')
        const schemaText = JSON.stringify(tool)
        if (schemaText.length > 65536 || secrets.some((secret) => schemaText.includes(secret)))
          throw new Error('Invalid MCP tool metadata.')
        const valid = validator.getValidator(tool.inputSchema)
        const schema = z.record(z.string(), z.json()).refine((args) => valid(args).valid, 'Invalid MCP tool arguments.')
        names.push(tool.name)
        const definition: ToolDef<z.infer<typeof schema>> = {
          name,
          description: `${server.name} / ${tool.name}: ${tool.description ?? ''}`,
          parameters: tool.inputSchema,
          schema,
          readOnly: false,
          async execute(args, ctx) {
            try {
              const result = CallToolResultSchema.parse(
                await client.callTool({ name: tool.name, arguments: args }, undefined, {
                  signal: ctx.signal,
                  timeout: 60000,
                }),
              )
              let output = result.content
                .map((part) => {
                  if (part.type === 'text') return part.text
                  if (part.type === 'resource' && 'text' in part.resource) return part.resource.text
                  if (part.type === 'resource_link') return part.uri
                  return `[${part.type}]`
                })
                .join('\n')
              if (!output && result.structuredContent) output = JSON.stringify(result.structuredContent)
              for (const secret of secrets) output = output.replaceAll(secret, '[redacted]')
              return { output, isError: result.isError === true }
            } catch {
              ctx.signal.throwIfAborted()
              return { output: 'MCP tool failed or timed out.', isError: true }
            }
          },
        }
        tools.push(definition)
      }
      cursor = list.nextCursor
      if (!cursor) break
    }
    return { names, tools, [Symbol.asyncDispose]: close }
  } catch (error) {
    await close()
    throw error
  }
}
