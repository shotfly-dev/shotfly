import { z } from 'zod'
import type { KeyProblem } from './server'

const schema = z.object({
  SHOTFLY_API_KEY: z.string().optional(),
  SHOTFLY_API_URL: z.string().url().default('https://api.shotfly.dev'),
})

export interface McpConfig {
  apiUrl: string
  apiKey?: string
  keyProblem?: KeyProblem
}

/**
 * A missing or wrong key does not stop the server: it starts, and every tool call explains how to
 * get a key (docs/agent-integrations.md). A server that exits leaves the user with nothing but
 * "failed to start" in their MCP client. A malformed API URL is still fatal.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): McpConfig {
  const parsed = schema.safeParse(env)
  if (!parsed.success)
    throw new Error(parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '))
  const apiUrl = parsed.data.SHOTFLY_API_URL
  const key = (parsed.data.SHOTFLY_API_KEY ?? '').trim()
  // The Claude Code plugin passes `${user_config.api_key}`: empty or unexpanded means no key.
  if (!key || key.includes('${')) return { apiUrl, keyProblem: 'missing' }
  if (!key.startsWith('sk_')) return { apiUrl, keyProblem: 'not_secret' }
  return { apiUrl, apiKey: key }
}
