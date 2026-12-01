import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

/**
 * M2-08 acceptance as far as it can go without a desktop app: the server is started the
 * way MCP clients (Claude Desktop, Claude Code, Cursor) start it — a child process speaking
 * JSON-RPC over stdio, configured through env — and driven by the SDK client those apps use.
 */
const entry = fileURLToPath(new URL('../src/index.ts', import.meta.url))
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=',
  'base64',
)

describe('MCP server over stdio (how desktop clients launch it)', () => {
  let api: Server
  let apiUrl = ''
  const seen: Array<{ method: string; path: string; auth?: string; body: string }> = []

  beforeAll(async () => {
    // Stand-in for the Shotfly API: only the calls the MCP server makes.
    api = createServer((req, res) => {
      let body = ''
      req.on('data', (c) => (body += c))
      req.on('end', () => {
        seen.push({ method: req.method!, path: req.url!, auth: req.headers.authorization, body })
        if (req.url === '/v1/screenshot') {
          res.setHeader('content-type', 'application/json')
          res.end(
            JSON.stringify({
              url: `${apiUrl}/v1/files/tok`,
              content_type: 'image/png',
              bytes: PNG.length,
              width: 1,
              height: 1,
              credits_charged: 1,
              metadata: { title: 'Example Domain' },
            }),
          )
        } else if (req.url === '/v1/files/tok') {
          res.setHeader('content-type', 'image/png')
          res.end(PNG)
        } else if (req.url === '/v1/usage') {
          res.setHeader('content-type', 'application/json')
          res.end(JSON.stringify({ plan: 'free', credits_used: 1, credits_included: 100 }))
        } else {
          res.statusCode = 404
          res.end()
        }
      })
    })
    await new Promise<void>((r) => api.listen(0, '127.0.0.1', r))
    apiUrl = `http://127.0.0.1:${(api.address() as AddressInfo).port}`
  })
  afterAll(() => new Promise<void>((r) => api.close(() => r())))

  it('starts from a client config, lists tools and calls both', async () => {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ['--import', 'tsx', entry],
      env: {
        PATH: process.env.PATH ?? '',
        SHOTFLY_API_KEY: 'sk_stdio_test',
        SHOTFLY_API_URL: apiUrl,
      },
      stderr: 'pipe',
    })
    const client = new Client({ name: 'stdio-e2e', version: '1.0.0' })
    await client.connect(transport)
    try {
      expect(client.getServerVersion()?.name).toMatch(/shotfly/i)
      const tools = await client.listTools()
      expect(tools.tools.map((t) => t.name).sort()).toEqual(['get_usage', 'take_screenshot'])
      const shot = tools.tools.find((t) => t.name === 'take_screenshot')!
      expect(shot.inputSchema.properties).toHaveProperty('url')

      const result = await client.callTool({
        name: 'take_screenshot',
        arguments: { url: 'https://example.com' },
      })
      const content = result.content as Array<{ type: string; data?: string; mimeType?: string }>
      expect(content[0]).toMatchObject({
        type: 'image',
        mimeType: 'image/png',
        data: PNG.toString('base64'),
      })

      const usage = await client.callTool({ name: 'get_usage', arguments: {} })
      expect(JSON.stringify(usage.content)).toContain('credits_used')

      // The key from the client config reaches the API as a bearer token, never in a URL.
      const shotCall = seen.find((s) => s.path === '/v1/screenshot')!
      expect(shotCall).toMatchObject({ method: 'POST', auth: 'Bearer sk_stdio_test' })
      expect(seen.every((s) => !s.path.includes('sk_stdio_test'))).toBe(true)
    } finally {
      await client.close()
    }
  }, 60_000)

  it('starts without a key, as a plugin left blank launches it, and explains what to do', async () => {
    const before = seen.length
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ['--import', 'tsx', entry],
      env: {
        PATH: process.env.PATH ?? '',
        SHOTFLY_API_KEY: '${user_config.api_key}',
        SHOTFLY_API_URL: apiUrl,
      },
      stderr: 'pipe',
    })
    let stderr = ''
    transport.stderr?.on('data', (c: Buffer) => (stderr += c.toString()))
    const client = new Client({ name: 'stdio-e2e', version: '1.0.0' })
    await client.connect(transport)
    try {
      const result = await client.callTool({
        name: 'take_screenshot',
        arguments: { url: 'https://example.com' },
      })
      expect(result.isError).toBe(true)
      expect(JSON.stringify(result.content)).toContain('https://shotfly.dev/signup?utm_source=mcp')
      expect(stderr).toMatch(/SHOTFLY_API_KEY/)
      expect(seen.length).toBe(before)
    } finally {
      await client.close()
    }
  }, 60_000)

  it('still refuses to start with a malformed API URL', async () => {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ['--import', 'tsx', entry],
      env: { PATH: process.env.PATH ?? '', SHOTFLY_API_KEY: 'sk_x', SHOTFLY_API_URL: 'nope' },
      stderr: 'pipe',
    })
    let stderr = ''
    transport.stderr?.on('data', (c: Buffer) => (stderr += c.toString()))
    const client = new Client({ name: 'stdio-e2e', version: '1.0.0' })
    await expect(client.connect(transport)).rejects.toThrow()
    expect(stderr).toMatch(/SHOTFLY_API_URL/)
  }, 60_000)
})
