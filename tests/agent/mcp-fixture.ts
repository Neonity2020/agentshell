import { writeFileSync } from 'node:fs'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'

const server = new Server({ name: 'offline', version: '1' }, { capabilities: { tools: {} } })
server.setRequestHandler(ListToolsRequestSchema, async ({ params }) => ({
  tools: [
    {
      name: params?.cursor ? 'echo.second' : 'echo',
      description: 'Repeat text',
      inputSchema: {
        type: 'object',
        properties: { text: { type: 'string' } },
        required: ['text'],
        additionalProperties: false,
      },
    },
  ],
  nextCursor: params?.cursor ? undefined : 'second',
}))
server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
  const text = String(params.arguments?.text)
  if (text === 'wait') {
    writeFileSync('started', 'yes')
    await new Promise(() => {})
  }
  return {
    content: [{ type: 'text', text: process.env.AGENTSHELL_HOME ? 'unexpected environment' : text }],
    isError: text === 'fail',
  }
})
await server.connect(new StdioServerTransport())
