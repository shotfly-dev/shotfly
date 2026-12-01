#!/usr/bin/env node
// Shotfly screenshot client for the Agent Skill. Node.js 18+, no dependencies.
//
//   node shotfly.mjs <url> [--out=FILE] [--<param>[=value] ...]
//   node shotfly.mjs --html-file=FILE [--out=FILE] [--<param>[=value] ...]
//   node shotfly.mjs --usage
//
// Prints one line of JSON. Exit code 0 = success, 1 = the API or the network failed,
// 2 = nothing was sent (missing key, bad arguments, local address).
// Environment: SHOTFLY_API_KEY (secret key, sk_...), SHOTFLY_API_URL (optional).
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

const VERSION = '0.2.0'
const SITE = 'https://shotfly.dev'
const CLIENT = 'agent-skill'
const DEFAULT_API = 'https://api.shotfly.dev'
const TIMEOUT_MS = 120_000
/** Options the script handles itself; everything else is sent to the API as a parameter. */
const LOCAL_OPTIONS = new Set(['out', 'html_file', 'usage', 'help'])
/** Plan limits a paid plan raises. */
const PLAN_LIMIT_CODES = new Set(['quota_exceeded', 'rate_limited', 'concurrency_limited'])
const EXTENSIONS = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'application/pdf': 'pdf',
}

const USAGE = [
  'Usage:',
  '  node shotfly.mjs <url> [--out=FILE] [--<param>[=value] ...]',
  '  node shotfly.mjs --html-file=FILE [--out=FILE] [--<param>[=value] ...]',
  '  node shotfly.mjs --usage',
  'Parameters: references/parameters.md (for example --full-page --device=iphone_15 --format=webp).',
].join('\n')

class LocalError extends Error {
  constructor(code, message, extra = {}) {
    super(message)
    this.code = code
    this.extra = extra
  }
}

function siteLink(path, campaign) {
  const url = new URL(path, SITE)
  url.searchParams.set('utm_source', CLIENT)
  url.searchParams.set('utm_medium', 'agent')
  url.searchParams.set('utm_campaign', campaign)
  return url.toString()
}

function print(result) {
  process.stdout.write(`${JSON.stringify(result)}\n`)
}

function fail(exitCode, error) {
  print({ ok: false, error })
  process.exitCode = exitCode
}

function parseArgs(argv) {
  const positional = []
  const options = {}
  for (const arg of argv) {
    if (!arg.startsWith('--')) {
      positional.push(arg)
      continue
    }
    const eq = arg.indexOf('=')
    const name = (eq === -1 ? arg.slice(2) : arg.slice(2, eq)).replace(/-/g, '_')
    if (!/^[a-z][a-z0-9_]*$/.test(name))
      throw new LocalError('invalid_arguments', `Unknown option ${arg}.\n${USAGE}`)
    options[name] = eq === -1 ? 'true' : arg.slice(eq + 1)
  }
  return { positional, options }
}

function readKey() {
  const key = (process.env.SHOTFLY_API_KEY ?? '').trim()
  if (!key || key.includes('${')) {
    throw new LocalError(
      'missing_api_key',
      'SHOTFLY_API_KEY is not set. Ask the user to create a key (there is a free plan) and set SHOTFLY_API_KEY in their shell or agent settings. Do not ask them to paste the key into the conversation.',
      {
        signup_url: siteLink('/signup', 'missing_key'),
        keys_url: `${SITE}/dashboard/keys`,
      },
    )
  }
  if (!key.startsWith('sk_')) {
    throw new LocalError(
      'invalid_api_key',
      'SHOTFLY_API_KEY must be a secret key (sk_...), not the public key (pk_...).',
      { keys_url: `${SITE}/dashboard/keys` },
    )
  }
  return key
}

function readApiOrigin() {
  const raw = (process.env.SHOTFLY_API_URL ?? '').trim() || DEFAULT_API
  let url
  try {
    url = new URL(raw)
  } catch {
    throw new LocalError('invalid_config', 'SHOTFLY_API_URL is not a valid URL.')
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:')
    throw new LocalError('invalid_config', 'SHOTFLY_API_URL must be an http(s) URL.')
  return url.origin
}

/**
 * Addresses the API can never reach from the public internet. A convenience only: the API runs
 * its own URL checks on every request, and this script never connects to the target itself.
 */
function isLocalHost(hostname) {
  const h = hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '')
  if (h === 'localhost' || h === '0.0.0.0' || h === '::' || h === '::1') return true
  if (/\.(localhost|local|internal|lan|test|home\.arpa)$/.test(h)) return true
  const v4 = h.match(/^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/)
  if (v4) {
    const a = Number(v4[1])
    const b = Number(v4[2])
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168)
    )
  }
  return h.includes(':') && /^(fc|fd|fe[89ab])/.test(h)
}

function targetUrl(raw) {
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : `https://${raw}`
  let url
  try {
    url = new URL(withScheme)
  } catch {
    throw new LocalError('invalid_arguments', `Not a valid URL: ${raw}`)
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:')
    throw new LocalError('invalid_arguments', 'Only http and https URLs can be captured.')
  if (isLocalHost(url.hostname)) {
    throw new LocalError(
      'local_url',
      `Shotfly renders pages from the public internet and cannot reach ${url.hostname}. Use a public URL, such as a preview deployment, or a local browser for local pages.`,
    )
  }
  return url
}

async function request(url, init) {
  try {
    return await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) })
  } catch (err) {
    const timedOut = err?.name === 'TimeoutError' || err?.name === 'AbortError'
    throw new LocalError(
      timedOut ? 'client_timeout' : 'network_error',
      timedOut
        ? `No answer from the Shotfly API within ${TIMEOUT_MS / 1000} seconds.`
        : `Could not reach the Shotfly API: ${err?.cause?.code ?? err?.message ?? 'unknown error'}.`,
      { exit: 1 },
    )
  }
}

async function readJson(res) {
  try {
    return await res.json()
  } catch {
    return undefined
  }
}

/** The API's error, plus what an agent needs to act on it. API errors are never charged. */
function apiError(res, body) {
  const e = body?.error ?? {}
  const code = e.code ?? `http_${res.status}`
  const error = {
    code,
    message: e.message ?? `The Shotfly API answered HTTP ${res.status}.`,
    credits_charged: 0,
  }
  if (e.request_id) error.request_id = e.request_id
  if (e.retry_hint) error.retry_hint = e.retry_hint
  if (e.details !== undefined) error.details = e.details
  if (e.docs_url) error.docs_url = e.docs_url
  const retryAfter = Number(res.headers.get('retry-after'))
  if (Number.isFinite(retryAfter) && retryAfter > 0) error.retry_after_seconds = retryAfter
  if (PLAN_LIMIT_CODES.has(code)) error.upgrade_url = siteLink('/dashboard/billing', code)
  if (code === 'unauthorized') error.keys_url = `${SITE}/dashboard/keys`
  return error
}

function headers(key, json) {
  return {
    authorization: `Bearer ${key}`,
    accept: 'application/json',
    'user-agent': `shotfly-skill/${VERSION}`,
    ...(json ? { 'content-type': 'application/json' } : {}),
  }
}

/** Adds `low_balance` and `upgrade_url` when less than 10% of the period's credits are left. */
function flagLowBalance(result, remaining, limit) {
  if (Number.isFinite(remaining) && limit > 0 && remaining / limit < 0.1) {
    result.low_balance = true
    result.upgrade_url = siteLink('/dashboard/billing', 'low_balance')
  }
  return result
}

/** X-Credits-Remaining / X-Credits-Limit of a screenshot response, when the API sent them. */
function creditBalance(res) {
  const remaining = res.headers.get('x-credits-remaining')
  const limit = res.headers.get('x-credits-limit')
  if (remaining === null || limit === null) return {}
  return { credits_remaining: Number(remaining), credits_limit: Number(limit) }
}

async function usage(api, key) {
  const res = await request(`${api}/v1/usage`, { headers: headers(key, false) })
  const body = await readJson(res)
  if (!res.ok || !body || body.error) return fail(1, apiError(res, body))
  print(
    flagLowBalance(
      { ok: true, ...body },
      Number(body.credits_remaining),
      Number(body.credits_limit),
    ),
  )
}

function defaultOut(label, contentType) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const ext = EXTENSIONS[contentType] ?? 'bin'
  return join(tmpdir(), 'shotfly', `${label.replace(/[^a-z0-9.-]/gi, '-')}-${stamp}.${ext}`)
}

async function screenshot(api, key, positional, options) {
  if (positional.length > 1)
    throw new LocalError('invalid_arguments', `Pass one URL at a time.\n${USAGE}`)
  const rawUrl = positional[0] ?? options.url
  if (!rawUrl === !options.html_file)
    throw new LocalError('invalid_arguments', `Pass either a URL or --html-file.\n${USAGE}`)

  const params = {}
  for (const [name, value] of Object.entries(options)) {
    if (!LOCAL_OPTIONS.has(name) && name !== 'url') params[name] = value
  }
  let label
  if (rawUrl) {
    const url = targetUrl(rawUrl)
    params.url = url.toString()
    label = url.hostname
  } else {
    if (options.html_file === 'true')
      throw new LocalError('invalid_arguments', 'Use --html-file=FILE.')
    try {
      params.html = await readFile(resolve(options.html_file), 'utf8')
    } catch (err) {
      throw new LocalError('invalid_arguments', `Cannot read ${options.html_file}: ${err.code}.`)
    }
    label = 'html'
  }
  params.response_type = 'json'

  const res = await request(`${api}/v1/screenshot`, {
    method: 'POST',
    headers: headers(key, true),
    body: JSON.stringify(params),
  })
  const body = await readJson(res)
  if (!res.ok || !body || body.error) return fail(1, apiError(res, body))

  const charged = {
    credits_charged: body.credits_charged,
    request_id: body.request_id,
    ...creditBalance(res),
  }
  let fileUrl
  try {
    fileUrl = new URL(body.url)
  } catch {
    fileUrl = undefined
  }
  if (!fileUrl || fileUrl.origin !== api) {
    return fail(1, {
      code: 'untrusted_link',
      message: 'The API returned a file link outside the API origin; it was not downloaded.',
      ...charged,
    })
  }
  const file = await request(fileUrl, { headers: { 'user-agent': `shotfly-skill/${VERSION}` } })
  if (!file.ok) {
    return fail(1, {
      code: 'download_failed',
      message: `The screenshot was taken but downloading it failed (HTTP ${file.status}). The same request within the cache period is served from cache and costs nothing.`,
      ...charged,
    })
  }
  const bytes = Buffer.from(await file.arrayBuffer())
  const contentType = body.content_type ?? file.headers.get('content-type') ?? ''
  const out =
    options.out && options.out !== 'true' ? resolve(options.out) : defaultOut(label, contentType)
  await mkdir(dirname(out), { recursive: true })
  await writeFile(out, bytes)

  const result = {
    ok: true,
    file: out,
    content_type: contentType,
    bytes: bytes.length,
    width: body.width,
    height: body.height,
    ...charged,
    cache: body.cache,
    metadata: body.metadata ?? null,
  }
  if ('markdown' in body) {
    if (typeof body.markdown === 'string') {
      const mdFile = `${out.replace(/\.[^./\\]+$/, '')}.md`
      await writeFile(mdFile, body.markdown)
      result.markdown_file = mdFile
    } else {
      result.markdown_file = null
    }
  }
  print(flagLowBalance(result, charged.credits_remaining, charged.credits_limit))
}

async function main() {
  const { positional, options } = parseArgs(process.argv.slice(2))
  if (options.help) {
    process.stdout.write(`${USAGE}\n`)
    return
  }
  const key = readKey()
  const api = readApiOrigin()
  if (options.usage) return usage(api, key)
  return screenshot(api, key, positional, options)
}

main().catch((err) => {
  if (err instanceof LocalError) {
    const { exit, ...extra } = err.extra
    return fail(exit ?? 2, { code: err.code, message: err.message, ...extra })
  }
  fail(1, { code: 'unexpected_error', message: String(err?.message ?? err) })
})
