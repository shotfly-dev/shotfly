<!-- Generated from the Shotfly API specification. Do not edit by hand. -->

# Credits and plan limits

## What a screenshot costs

- A successful screenshot on the standard or stealth tiers costs 1 credit.
- Asking for a specific exit country (`geo`) adds 2 credits.
- A result delivered by the premium anti-bot tier costs 5 credits in total, `geo` included. The API only tries that tier with `stealth=true` or `escalation=auto`, and never when `max_credits` is lower.
- Results served from cache cost nothing. `fresh=true` skips the cache, so use it only when the user needs a new capture.
- Every error costs nothing: failed renders, bot challenges, blank pages, HTTP errors, timeouts and plan limits.
- `credits_charged` in each result is what the request actually cost.

## Free plan

- 100 credits a month.
- 20 requests a minute and 2 requests at a time.
- 1 monitor, checked at most once a day.

Paid plans raise every limit: https://shotfly.dev/pricing
