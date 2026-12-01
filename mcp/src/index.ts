#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { loadConfig } from './config'
import { createShotflyMcpServer } from './server'

// Usage in an MCP client config: { "command": "shotfly-mcp", "env": { "SHOTFLY_API_KEY": "sk_…" } }
const config = loadConfig()
if (config.keyProblem) {
  // stdout carries the protocol; stderr shows up in the client's MCP logs.
  console.error(
    'shotfly-mcp: SHOTFLY_API_KEY is not a usable secret key; tools will explain how to set one.',
  )
}
const server = createShotflyMcpServer(config)
await server.connect(new StdioServerTransport())
