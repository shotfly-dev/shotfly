# Shotfly MCP server

MCP server for [Shotfly](https://shotfly.dev), the website screenshot API. It gives AI agents a `take_screenshot` tool that renders a page in a real browser and returns the image with the page's title, description and Open Graph image. Failed captures, bot-challenge pages and blank pages are never billed.

The server is a thin client of the public Shotfly API: requests are billed, cached and checked exactly like any other API call.

## Requirements

- Node.js 22 or newer.
- A Shotfly secret key (`sk_…`). Create one in the [dashboard](https://shotfly.dev/dashboard/keys); the free plan includes 100 screenshots a month.

## Setup

### Claude Code

```bash
claude mcp add shotfly --env SHOTFLY_API_KEY=sk_your_key -- npx -y @shotfly/mcp
```

### Claude Desktop, Cursor and other MCP clients

Add this to the client's MCP configuration (for Claude Desktop, `claude_desktop_config.json`; for Cursor, `.cursor/mcp.json`):

```json
{
  "mcpServers": {
    "shotfly": {
      "command": "npx",
      "args": ["-y", "@shotfly/mcp"],
      "env": { "SHOTFLY_API_KEY": "sk_your_key" }
    }
  }
}
```

The key stays on your machine: the server runs locally and sends it only to the Shotfly API.

## Tools

### `take_screenshot`

| Argument | Type | Description |
| --- | --- | --- |
| `url` | string, required | Page to capture (http or https). |
| `full_page` | boolean | Capture the whole scrollable page. |
| `device` | `desktop`, `desktop_hd`, `iphone_15`, `pixel_8`, `ipad` | Viewport preset. |
| `format` | `png`, `jpeg`, `webp` | Image format. Default `webp`. |
| `dark_mode` | boolean | Render with `prefers-color-scheme: dark`. |
| `wait_for_selector` | string | Wait until this CSS selector is visible before capturing. |
| `delay` | integer | Extra wait in milliseconds before capturing (up to 10000). |
| `markdown` | boolean | Also return the page text as Markdown. |
| `escalation` | `none`, `auto` | `auto` allows the premium anti-bot tier when a site serves a bot challenge. It costs more credits; see [pricing](https://shotfly.dev/pricing). |
| `max_credits` | integer | Never spend more than this many credits on the request. |

Returns the screenshot as an image, plus JSON with a link to the file (valid for one hour), its dimensions, the credits charged and the credits left this billing period, whether it came from cache, the request id and the page metadata. When less than 10% of the period's credits are left, the result says so once per session, with a link to more credits. With `markdown`, the page text follows as a separate text block, cut at 60,000 characters. Images larger than 4 MB are returned as the link only, to keep the model's context small. Cookie banners are rejected and ads are blocked.

Errors come back as tool errors with the [error code](https://shotfly.dev/docs/errors) and what to do next, and are never charged. When a plan limit is reached (`quota_exceeded`, `rate_limited`, `concurrency_limited`), the error includes a link to upgrade.

### `get_usage`

Shows the current plan, billing period and credits used, and points out when less than 10% of the period's credits are left.

## Configuration

| Variable | Required | Description |
| --- | --- | --- |
| `SHOTFLY_API_KEY` | yes | Secret key (`sk_…`) from the dashboard. |
| `SHOTFLY_API_URL` | no | API origin. Default `https://api.shotfly.dev`. |

If `SHOTFLY_API_KEY` is missing or is not a secret key, the server still starts and every tool call answers with how to create and set a key, so the agent can tell you instead of the client reporting a failed start.

## Billing

Each successful screenshot costs credits, like any other API request; see [pricing](https://shotfly.dev/pricing). Failed renders, bot challenges, blank pages and cache hits cost nothing. Every result reports `credits_charged`.

## Links

- [Documentation](https://shotfly.dev/docs)
- [Parameters](https://shotfly.dev/docs/parameters)
- [Pricing](https://shotfly.dev/pricing)
- Support: support@shotfly.dev

## License

MIT
