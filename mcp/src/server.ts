import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'

/** Why there is no usable key: none configured, or a public `pk_` key instead of `sk_`. */
export type KeyProblem = 'missing' | 'not_secret'

export interface McpOptions {
  apiUrl: string
  /** Absent when `keyProblem` is set: tools then explain how to get a key instead of failing. */
  apiKey?: string
  keyProblem?: KeyProblem
  fetch?: typeof fetch
}

/** Reported to MCP clients; must equal the npm package version (test/mcp.test.ts checks). */
export const SERVER_VERSION = '0.3.0'

/** Images above this size are returned as a link only, to keep the model context small. */
const MAX_INLINE_BYTES = 4 * 1024 * 1024
/** Page Markdown above this length is cut, for the same reason. */
const MAX_MARKDOWN_CHARS = 60_000

const SITE = 'https://shotfly.dev'
/** Plan limits a paid plan raises; their errors carry an upgrade link. */
const PLAN_LIMIT_CODES = new Set(['quota_exceeded', 'rate_limited', 'concurrency_limited'])

/** Site link tagged with where the visitor came from (docs/agent-integrations.md "链接约定"). */
export function siteLink(path: string, campaign: string): string {
  const url = new URL(path, SITE)
  url.searchParams.set('utm_source', 'mcp')
  url.searchParams.set('utm_medium', 'agent')
  url.searchParams.set('utm_campaign', campaign)
  return url.toString()
}

type Content = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }
const text = (t: string): Content => ({ type: 'text', text: t })
const errorResult = (t: string) => ({ isError: true, content: [text(t)] })

/** Less than this share of the period's credits left counts as a low balance. */
const LOW_BALANCE_SHARE = 0.1
const LOW_BALANCE_TEXT = `Less than 10% of this period's credits are left. More credits: ${siteLink('/dashboard/billing', 'low_balance')}`

function isLow(remaining: number, limit: number) {
  return limit > 0 && remaining / limit < LOW_BALANCE_SHARE
}

/** The balance headers of a screenshot response (X-Credits-Remaining, X-Credits-Limit). */
function creditBalance(res: Response): { remaining: number; limit: number } | undefined {
  const remaining = Number(res.headers.get('x-credits-remaining') ?? NaN)
  const limit = Number(res.headers.get('x-credits-limit') ?? NaN)
  return Number.isFinite(remaining) && Number.isFinite(limit) ? { remaining, limit } : undefined
}

function keyError(problem: KeyProblem) {
  return errorResult(
    problem === 'missing'
      ? `missing_api_key: No Shotfly API key is configured. The user can create one at ${siteLink('/signup', 'missing_key')} (there is a free plan) and set SHOTFLY_API_KEY in this MCP server's configuration, then restart the client. Do not ask them to paste the key into the conversation.`
      : `invalid_api_key: SHOTFLY_API_KEY must be a secret key (sk_…), not the public key (pk_…). Keys: ${SITE}/dashboard/keys`,
  )
}

interface ApiError {
  error?: { code?: string; message?: string; retry_hint?: string; request_id?: string }
}

async function readJson(res: Response): Promise<(Record<string, unknown> & ApiError) | undefined> {
  try {
    return (await res.json()) as Record<string, unknown> & ApiError
  } catch {
    return undefined
  }
}

/** One readable error for the agent, with the next step. API errors are never charged. */
function apiErrorText(res: Response, body: ApiError | undefined): string {
  const e = body?.error
  const code = e?.code ?? String(res.status)
  const lines = [
    `${code}: ${e?.message ?? 'request failed'}${e?.retry_hint ? ` (${e.retry_hint})` : ''}`,
    'Not charged.',
  ]
  const retryAfter = Number(res.headers.get('retry-after'))
  if (Number.isFinite(retryAfter) && retryAfter > 0)
    lines.push(`Retry after ${retryAfter} seconds.`)
  if (PLAN_LIMIT_CODES.has(code))
    lines.push(`To raise this limit, upgrade the plan: ${siteLink('/dashboard/billing', code)}`)
  if (code === 'unauthorized') lines.push(`Check the key: ${SITE}/dashboard/keys`)
  if (e?.request_id) lines.push(`Request id: ${e.request_id}`)
  return lines.join('\n')
}

/**
 * MCP server for AI agents (M2-08): a thin wrapper over the public API, so it bills, caches
 * and refuses unsafe URLs exactly like a normal request.
 */
export function createShotflyMcpServer(opts: McpOptions): McpServer {
  const doFetch = opts.fetch ?? fetch
  const base = opts.apiUrl.replace(/\/$/, '')
  const apiOrigin = new URL(base).origin
  const userAgent = `shotfly-mcp/${SERVER_VERSION}`
  const headers = {
    authorization: `Bearer ${opts.apiKey ?? ''}`,
    'content-type': 'application/json',
    'user-agent': userAgent,
  }
  const keyProblem: KeyProblem | undefined = opts.apiKey
    ? undefined
    : (opts.keyProblem ?? 'missing')
  const server = new McpServer({ name: 'shotfly', version: SERVER_VERSION })
  // Point out a low balance once per server process, not on every screenshot.
  let lowBalanceNoted = false

  server.registerTool(
    'take_screenshot',
    {
      title: 'Take a website screenshot',
      description:
        'Render a public web page in a real browser and return the screenshot plus page metadata (title, description, Open Graph image), optionally with the page text as Markdown. Cookie banners and ads are removed. Only successful screenshots cost credits; errors and cached results are free. Cannot reach localhost or private networks.',
      inputSchema: {
        url: z.string().describe('Page to capture (http or https).'),
        full_page: z.boolean().optional().describe('Capture the whole scrollable page.'),
        device: z.enum(['desktop', 'desktop_hd', 'iphone_15', 'pixel_8', 'ipad']).optional(),
        format: z.enum(['png', 'jpeg', 'webp']).optional(),
        dark_mode: z.boolean().optional(),
        wait_for_selector: z.string().optional().describe('CSS selector to wait for.'),
        delay: z
          .number()
          .int()
          .optional()
          .describe('Extra wait in milliseconds before capturing, for pages that render late.'),
        markdown: z.boolean().optional().describe('Also return the page text as Markdown.'),
        escalation: z
          .enum(['none', 'auto'])
          .optional()
          .describe(
            'auto allows the premium anti-bot tier when the site serves a bot challenge. It costs more credits than a normal screenshot: ask the user first, and set max_credits.',
          ),
        max_credits: z
          .number()
          .int()
          .optional()
          .describe('Never spend more than this many credits on the request.'),
      },
    },
    async (args) => {
      if (keyProblem) return keyError(keyProblem)
      const res = await doFetch(`${base}/v1/screenshot`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ ...args, format: args.format ?? 'webp', response_type: 'json' }),
      })
      const body = await readJson(res)
      if (!res.ok || !body || body.error) return errorResult(apiErrorText(res, body))

      const balance = creditBalance(res)
      const summary = {
        url: body.url,
        content_type: body.content_type,
        width: body.width,
        height: body.height,
        credits_charged: body.credits_charged,
        cache: body.cache,
        request_id: body.request_id,
        credits_remaining: balance?.remaining,
        metadata: body.metadata,
      }
      const content: Content[] = [text(JSON.stringify(summary, null, 2))]
      const fileUrl = typeof body.url === 'string' ? URL.parse(body.url) : null
      // Only fetch files from the API itself; anything else stays a link.
      if (fileUrl?.origin === apiOrigin && Number(body.bytes ?? 0) <= MAX_INLINE_BYTES) {
        const file = await doFetch(fileUrl.toString(), { headers: { 'user-agent': userAgent } })
        if (file.ok) {
          content.unshift({
            type: 'image',
            data: Buffer.from(await file.arrayBuffer()).toString('base64'),
            mimeType: typeof body.content_type === 'string' ? body.content_type : 'image/webp',
          })
        }
      }
      if (typeof body.markdown === 'string') {
        const md = body.markdown
        content.push(
          text(
            md.length > MAX_MARKDOWN_CHARS
              ? `Page content as Markdown (first ${MAX_MARKDOWN_CHARS} of ${md.length} characters):\n\n${md.slice(0, MAX_MARKDOWN_CHARS)}`
              : `Page content as Markdown:\n\n${md}`,
          ),
        )
      }
      if (balance && isLow(balance.remaining, balance.limit) && !lowBalanceNoted) {
        lowBalanceNoted = true
        content.push(text(LOW_BALANCE_TEXT))
      }
      return { content }
    },
  )

  server.registerTool(
    'get_usage',
    {
      title: 'Shotfly credit usage',
      description: 'Show the current plan, billing period and remaining credits.',
      inputSchema: {},
    },
    async () => {
      if (keyProblem) return keyError(keyProblem)
      const res = await doFetch(`${base}/v1/usage`, { headers })
      const raw = await res.text()
      if (!res.ok) return { isError: true, content: [text(raw)] }
      const content = [text(raw)]
      try {
        const u = JSON.parse(raw) as { credits_limit?: number; credits_remaining?: number }
        if (
          u.credits_limit !== undefined &&
          u.credits_remaining !== undefined &&
          isLow(u.credits_remaining, u.credits_limit)
        )
          content.push(text(LOW_BALANCE_TEXT))
      } catch {
        // Not JSON: the raw text above is all there is.
      }
      return { content }
    },
  )
  return server
}
