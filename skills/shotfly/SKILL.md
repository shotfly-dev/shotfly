---
name: shotfly
description: Capture screenshots of public web pages with the Shotfly API and save them as files. Viewport or full page, desktop, phone and tablet presets, dark mode, PNG, JPEG, WebP or PDF, plus the page title, description, Open Graph image and optional Markdown text. Use when the user asks to screenshot, capture or preview a public URL, check how a site looks on mobile or in dark mode, make images of a site for a README or docs, check a link preview, archive a page, or read a page as Markdown. Not for localhost or private networks, pages behind a login, or bulk crawling. Needs a Shotfly API key in SHOTFLY_API_KEY.
license: MIT
compatibility: Needs Node.js 18 or newer and network access to api.shotfly.dev.
metadata:
  homepage: https://shotfly.dev
  version: 0.2.0
---

# Shotfly screenshots

Shotfly renders a page in a real browser in the cloud, removes cookie banners and ads, and returns the image with the page's metadata. Only successful screenshots cost credits; errors and cached results cost nothing.

## 1. Pick the tool

- If a `take_screenshot` tool from the Shotfly MCP server is available and you only need to see the page, call it. It returns the image inline.
- Otherwise, or when you need a file on disk, Markdown, or a parameter the tool lacks, run the script:

```bash
node scripts/shotfly.mjs <url> [--out=FILE] [--<param>[=value] ...]
```

Run it from this skill's directory, or call it by its full path. It prints one line of JSON and exits 0 on success, 1 when the API or network failed, and 2 when nothing was sent.

## 2. Check that Shotfly can reach the page

Shotfly works from the public internet. Do not use it for:

- `localhost`, `127.0.0.1`, `*.local`, private IP ranges or intranet hosts. The script refuses these (`local_url`). Suggest a public preview URL, or a local browser for local pages.
- Pages that need the user to be logged in. Never ask the user for session cookies, tokens or passwords.
- Crawling many pages. Point the user to the asynchronous jobs API (https://shotfly.dev/docs) instead.

`--html-file=FILE` renders a local HTML file, but only self-contained HTML works: relative links to CSS, images or scripts do not load. The file is uploaded to Shotfly, so do not send files that contain secrets or personal data.

## 3. Take the screenshot

```bash
# Desktop viewport, saved to a temporary file
node scripts/shotfly.mjs https://example.com

# Full page on a phone, as WebP, saved into the project
node scripts/shotfly.mjs https://example.com --full-page --device=iphone_15 --format=webp --out=docs/images/home-mobile.webp

# Page text as Markdown next to the image
node scripts/shotfly.mjs https://example.com --markdown
```

A successful result looks like:

```json
{"ok":true,"file":"/tmp/shotfly/example.com-2026-12-01T10-00-00-000Z.png","content_type":"image/png","bytes":48213,"width":1280,"height":800,"credits_charged":1,"request_id":"req_...","credits_remaining":87,"credits_limit":100,"cache":"miss","metadata":{"title":"Example Domain"}}
```

Open `file` to look at the image. `metadata` has the fields the page declares: `title`, `description`, `image` (Open Graph image), `siteName`, `canonical`, `favicon`, `lang` and a few more. With `--markdown`, `markdown_file` holds the page text. Pass `--out` whenever the image belongs in the user's project; otherwise it goes to the system temp directory.

Common parameters (all of them: [references/parameters.md](references/parameters.md)):

| Need | Parameters |
| --- | --- |
| Whole page | `--full-page` |
| Phone or tablet | `--device=iphone_15`, `pixel_8` or `ipad` |
| Exact viewport | `--viewport-width=1440 --viewport-height=900` |
| Dark mode | `--dark-mode` |
| One element | `--selector=".hero"` |
| Smaller file | `--format=webp` or `--format=jpeg --quality=70` |
| PDF | `--format=pdf` |
| Wait for content | `--wait-for-selector="#app .loaded"` or `--delay=2000` |
| Hide elements | `--hide-selectors=".chat-widget,.promo"` |

## 4. Spend credits carefully

Credit costs and plan limits: [references/billing.md](references/billing.md). Follow these rules:

- Do not pass `--fresh` unless the user needs a new capture. Repeating a request within the cache period is free.
- Never turn on `--stealth` or `--escalation=auto` on your own. If a site answers `target_blocked`, tell the user that the premium anti-bot tier costs more credits (see billing.md), and retry once with `--escalation=auto --max-credits=<that cost>` only after they agree.
- `--geo=XX` costs extra. Use it only when the user asks for a country.
- Report `credits_charged` to the user after each screenshot. `credits_remaining` is what is left this billing period.
- When a result has `low_balance: true`, tell the user once in the conversation, with its `upgrade_url`. Do not repeat it on later screenshots.

## 5. When it fails

Every error costs nothing; tell the user so. The JSON has `error.code` and `error.message`. All codes: [references/errors.md](references/errors.md).

| Code | What to do |
| --- | --- |
| `missing_api_key` | Stop. Tell the user to create a key at `error.signup_url` and set `SHOTFLY_API_KEY` in their shell or agent settings, then restart the agent. Do not sign up for them, and do not ask them to paste the key into the chat. |
| `invalid_api_key`, `unauthorized` | The key is wrong or revoked. Point the user to `error.keys_url`. |
| `quota_exceeded` | The plan has no credits left this period. Tell the user once, with `error.upgrade_url`, and stop. |
| `rate_limited`, `concurrency_limited` | Wait `error.retry_after_seconds` (or a few seconds) and retry once. If it keeps happening, mention `error.upgrade_url` once. |
| `blank_page` | Retry once with `--wait-for-selector` for the main content, or `--delay=3000`. |
| `cookie_wall` | Retry once with `--hide-selectors` for the overlay. |
| `target_blocked` | See section 4: ask before using the premium tier. |
| `target_http_error` | The site itself returned an error or is down. Check the URL with the user. |
| `url_not_allowed`, `domain_blocked`, `local_url` | Shotfly cannot capture this address. Do not retry. |
| `invalid_params`, `credits_limit` | Fix the parameters using `error.details` or `error.message`. |
| `render_timeout`, `render_failed`, `internal_error`, `service_unavailable`, `network_error` | Retry once. If it fails again, report the error and `request_id`. |

Upgrade links are for plan limits only. Do not mention plans or upgrades after a successful screenshot.

## 6. Check the balance

```bash
node scripts/shotfly.mjs --usage
```

Returns the plan, period and credits used and remaining. Run it when the user asks, or after `quota_exceeded`, not before every screenshot: each screenshot result already carries `credits_remaining`. When less than 10% is left the result has `low_balance` and `upgrade_url`; mention them once.

## 7. Keep the key safe

- The script reads the key from `SHOTFLY_API_KEY` and sends it only in the `Authorization` header to the Shotfly API.
- Never print the key, put it in a URL or command line, or write it into project files.

## Recipes

README images, link-preview checks, device comparisons, page-to-Markdown and archiving: [references/recipes.md](references/recipes.md).
