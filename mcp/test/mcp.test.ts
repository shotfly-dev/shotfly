import { readFileSync } from 'node:fs'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { describe, expect, it } from 'vitest'
import { loadConfig } from '../src/config'
import { createShotflyMcpServer, SERVER_VERSION } from '../src/server'

async function connect(fetchImpl: typeof fetch) {
  const server = createShotflyMcpServer({
    apiUrl: 'https://api.test',
    apiKey: 'sk_test',
    fetch: fetchImpl,
  })
  const [a, b] = InMemoryTransport.createLinkedPair()
  const client = new Client({ name: 'test', version: '1.0.0' })
  await Promise.all([server.connect(a), client.connect(b)])
  return client
}

describe('MCP server', () => {
  it('reports the npm package version to clients', async () => {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
    expect(SERVER_VERSION).toBe(pkg.version)
    const client = await connect(async () => new Response('{}'))
    expect(client.getServerVersion()).toMatchObject({ name: 'shotfly', version: pkg.version })
  })

  it('keeps the MCP Registry metadata in step with the npm package', () => {
    const read = (f: string) => JSON.parse(readFileSync(new URL(f, import.meta.url), 'utf8'))
    const pkg = read('../package.json')
    const server = read('../server.json')
    expect(server.name).toBe(pkg.mcpName)
    expect(server.version).toBe(pkg.version)
    expect(server.packages).toEqual([
      expect.objectContaining({ registryType: 'npm', identifier: pkg.name, version: pkg.version }),
    ])
    expect(server.description.length).toBeLessThanOrEqual(100)
  })

  it('lists tools and returns the screenshot inline with metadata', async () => {
    const calls: Array<{ url: string; body?: string }> = []
    const client = await connect(async (input, init) => {
      const url = String(input)
      calls.push({ url, body: init?.body as string | undefined })
      if (url.endsWith('/v1/screenshot')) {
        return Response.json({
          url: 'https://api.test/v1/files/tok',
          content_type: 'image/webp',
          bytes: 4,
          width: 1280,
          height: 800,
          credits_charged: 1,
          metadata: { title: 'Example Domain' },
        })
      }
      return new Response(new Uint8Array([1, 2, 3, 4]), {
        headers: { 'content-type': 'image/webp' },
      })
    })
    const tools = await client.listTools()
    expect(tools.tools.map((t) => t.name).sort()).toEqual(['get_usage', 'take_screenshot'])

    const result = await client.callTool({
      name: 'take_screenshot',
      arguments: { url: 'https://example.com', full_page: true },
    })
    const content = result.content as Array<{
      type: string
      data?: string
      text?: string
      mimeType?: string
    }>
    expect(content[0]).toMatchObject({
      type: 'image',
      mimeType: 'image/webp',
      data: Buffer.from([1, 2, 3, 4]).toString('base64'),
    })
    expect(JSON.parse(content[1]!.text!)).toMatchObject({
      credits_charged: 1,
      metadata: { title: 'Example Domain' },
    })
    expect(JSON.parse(calls[0]!.body!)).toMatchObject({
      url: 'https://example.com',
      full_page: true,
      response_type: 'json',
    })
  })

  it('surfaces API errors to the agent without throwing', async () => {
    const client = await connect(async () =>
      Response.json(
        {
          error: {
            code: 'target_blocked',
            message: 'challenge',
            retry_hint: 'Set escalation=auto',
          },
        },
        { status: 422 },
      ),
    )
    const result = await client.callTool({
      name: 'take_screenshot',
      arguments: { url: 'https://example.com' },
    })
    expect(result.isError).toBe(true)
    expect((result.content as Array<{ text: string }>)[0]!.text).toContain('target_blocked')
  })

  it('starts without a usable key and says why, instead of failing to start', () => {
    for (const key of [undefined, '', '  ', '${user_config.api_key}']) {
      expect(loadConfig({ SHOTFLY_API_KEY: key })).toEqual({
        apiUrl: 'https://api.shotfly.dev',
        keyProblem: 'missing',
      })
    }
    expect(loadConfig({ SHOTFLY_API_KEY: 'pk_public' }).keyProblem).toBe('not_secret')
    expect(loadConfig({ SHOTFLY_API_KEY: 'sk_x' })).toEqual({
      apiUrl: 'https://api.shotfly.dev',
      apiKey: 'sk_x',
    })
    expect(() => loadConfig({ SHOTFLY_API_KEY: 'sk_x', SHOTFLY_API_URL: 'nope' })).toThrow()
  })

  it('explains how to get a key, without calling the API', async () => {
    const calls: string[] = []
    const server = createShotflyMcpServer({
      apiUrl: 'https://api.test',
      keyProblem: 'missing',
      fetch: async (input) => {
        calls.push(String(input))
        return new Response('{}')
      },
    })
    const [a, b] = InMemoryTransport.createLinkedPair()
    const client = new Client({ name: 'test', version: '1.0.0' })
    await Promise.all([server.connect(a), client.connect(b)])

    for (const name of ['take_screenshot', 'get_usage']) {
      const result = await client.callTool({
        name,
        arguments: name === 'take_screenshot' ? { url: 'https://example.com' } : {},
      })
      expect(result.isError).toBe(true)
      const text = (result.content as Array<{ text: string }>)[0]!.text
      expect(text).toMatch(/^missing_api_key:/)
      const link = new URL(/https:\/\/shotfly\.dev\/signup\S*/.exec(text)![0])
      expect(Object.fromEntries(link.searchParams)).toEqual({
        utm_source: 'mcp',
        utm_medium: 'agent',
        utm_campaign: 'missing_key',
      })
    }
    expect(calls).toEqual([])
  })

  it('names itself to the API and passes the new parameters through', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = []
    const client = await connect(async (input, init) => {
      calls.push({ url: String(input), init })
      if (String(input).endsWith('/v1/screenshot')) {
        return Response.json({
          url: 'https://api.test/v1/files/tok',
          content_type: 'image/webp',
          bytes: 4,
          credits_charged: 1,
          markdown: '# Example Domain',
        })
      }
      return new Response(new Uint8Array([1, 2, 3, 4]))
    })
    const result = await client.callTool({
      name: 'take_screenshot',
      arguments: {
        url: 'https://example.com',
        markdown: true,
        delay: 500,
        escalation: 'auto',
        max_credits: 5,
      },
    })
    const content = result.content as Array<{ type: string; text?: string }>
    expect(content.map((c) => c.type)).toEqual(['image', 'text', 'text'])
    expect(content[2]!.text).toBe('Page content as Markdown:\n\n# Example Domain')
    expect(JSON.parse(calls[0]!.init!.body as string)).toMatchObject({
      markdown: true,
      delay: 500,
      escalation: 'auto',
      max_credits: 5,
    })
    for (const c of calls)
      expect((c.init?.headers as Record<string, string>)['user-agent']).toBe(
        `shotfly-mcp/${SERVER_VERSION}`,
      )
  })

  it('returns a link only when the file is not on the API origin', async () => {
    const calls: string[] = []
    const client = await connect(async (input) => {
      calls.push(String(input))
      return Response.json({
        url: 'https://elsewhere.test/f',
        content_type: 'image/webp',
        bytes: 4,
      })
    })
    const result = await client.callTool({
      name: 'take_screenshot',
      arguments: { url: 'https://example.com' },
    })
    expect((result.content as Array<{ type: string }>).map((c) => c.type)).toEqual(['text'])
    expect(calls).toEqual(['https://api.test/v1/screenshot'])
  })

  it('adds an upgrade link to plan limits, but not to render failures', async () => {
    let next: Response = new Response()
    const client = await connect(async () => next)
    const call = async () => {
      const r = await client.callTool({
        name: 'take_screenshot',
        arguments: { url: 'https://example.com' },
      })
      return (r.content as Array<{ text: string }>)[0]!.text
    }

    next = Response.json(
      { error: { code: 'quota_exceeded', message: 'No credits left.' } },
      { status: 402 },
    )
    const quota = await call()
    expect(quota).toContain('Not charged.')
    expect(quota).toContain(
      'https://shotfly.dev/dashboard/billing?utm_source=mcp&utm_medium=agent&utm_campaign=quota_exceeded',
    )

    next = Response.json(
      { error: { code: 'rate_limited', message: 'Slow down.' } },
      { status: 429, headers: { 'retry-after': '7' } },
    )
    expect(await call()).toContain('Retry after 7 seconds.')

    next = Response.json({ error: { code: 'blank_page', message: 'Blank.' } }, { status: 422 })
    expect(await call()).not.toContain('dashboard/billing')
  })

  it('reports the balance after each screenshot and points out a low balance once', async () => {
    let remaining = 50
    const client = await connect(async (input) => {
      if (String(input).endsWith('/v1/screenshot')) {
        return Response.json(
          { url: 'https://elsewhere.test/f', content_type: 'image/webp', credits_charged: 1 },
          { headers: { 'x-credits-remaining': String(remaining), 'x-credits-limit': '100' } },
        )
      }
      return new Response()
    })
    const shoot = async () => {
      const r = await client.callTool({
        name: 'take_screenshot',
        arguments: { url: 'https://example.com' },
      })
      return (r.content as Array<{ text: string }>).map((c) => c.text)
    }
    const fine = await shoot()
    expect(JSON.parse(fine[0]!)).toMatchObject({ credits_remaining: 50 })
    expect(fine).toHaveLength(1)

    remaining = 9
    const low = await shoot()
    expect(low).toHaveLength(2)
    expect(low[1]).toContain('utm_campaign=low_balance')
    // Not again in the same session.
    expect(await shoot()).toHaveLength(1)
  })

  it('flags a low balance in get_usage', async () => {
    let usage = { plan: 'free', credits_limit: 100, credits_remaining: 5 }
    const client = await connect(async () => Response.json(usage))
    const low = await client.callTool({ name: 'get_usage', arguments: {} })
    expect(JSON.stringify(low.content)).toContain('utm_campaign=low_balance')
    usage = { plan: 'free', credits_limit: 100, credits_remaining: 50 }
    const fine = await client.callTool({ name: 'get_usage', arguments: {} })
    expect(fine.content).toHaveLength(1)
  })
})
