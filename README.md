# OpenAI Pi

Native Pi OpenAI and Codex accounts, model-aware speed selection and usage observations.

## Speed and accounts

Select an ordinary Responses model in `/model` for explicit Standard (`service_tier: default`). Select a supported `-fast` alias to request Fast (`priority`, the backward-compatible API spelling of `fast`), or run `/openai-speed fast` on an ordinary model. `/openai-speed standard|fast|ultrafast|auto|status` operates on the selected account and original model for the current session; `/codex-fast on|off|status` remains a compatibility command. Alias > session override > explicit caller tier > Standard. Select the ordinary model to change an alias's speed. Auto follows upstream project/account behavior. Reasoning remains Pi's independent setting.

The conservative catalog is reviewed against [Fast](https://developers.openai.com/api/docs/guides/fast-mode), [Ultrafast](https://developers.openai.com/api/docs/guides/ultrafast-mode) and [pricing](https://developers.openai.com/api/docs/pricing) on 2026-12-04. Fast aliases only appear for listed models present in Pi's native catalog. Ultrafast supports GPT-6.2 Astra/Sol, GPT-6 Astra and GPT-6.1 Sol, and is **disabled by default**. After verifying account eligibility, data residency and price, explicitly allow exact provider IDs, e.g.:

```sh
OPENAI_PI_ULTRAFAST_PROVIDERS=openai-personal pi
OPENAI_PI_STANDARD_ONLY_PROVIDERS=openai-work,openai-codex-work pi
```

Standard-only policy prevents explicit Fast/Ultrafast/Auto/Flex requests and takes precedence over Ultrafast opt-in. Provider names are credential slots, not verified account plans. The server remains the source of truth for entitlement and effective tier. No automatic fallback or account switching. Unknown models retain ordinary access without automatic paid-speed aliases. GPT-6.2 Ultrafast API data residency is US-only as of the review date; confirm your organization's requirements before enabling it. WebSockets are recommended by OpenAI for latency-sensitive tool loops; this extension leaves transport selection to Pi and does not add its own WebSocket client. No live entitlement, latency or billing verification is implied.

**Accounts.** Native providers keep their existing credentials. In addition, each offers independent `personal` and `work` logins, e.g. `openai-codex-work/gpt-6.2-sol-fast`. Use Pi's `/login` for the intended provider. Named `openai-*` slots use API keys; named `openai-codex-*` slots use ChatGPT OAuth. Named API-key slots require their own stored key and do not inherit `OPENAI_API_KEY`. To choose other slot names, start Pi with e.g. `OPENAI_PI_ACCOUNTS=studio,client pi`. Names are credential identifiers: changing a name does not move its login. Restart the session when reassigning a slot.

## Observability

`/openai-speed status` shows configured speed and the last terminal response's raw reported tier for the selected account/model, or unknown if absent. OpenAI may serve Standard after a Fast request; Codex's backend may report an ambiguous default value. Do not equate reported tier with a measured speed or billing guarantee. `/codex-usage` shows timestamped per-provider quota observations from response headers, including reset/window values when reported and API requests/tokens remaining. `/codex-usage live` reads only the selected Codex login's subscription limits from ChatGPT; no model prompt, redirects, or polling. WebSocket responses may not include quota headers. The internal quota endpoint can change. Local Pi 1.8.x cost estimates are not authoritative for newer tiers or subscription usage; in particular, Ultrafast pricing and Codex Fast response-tier accounting need upstream verification. Use actual API billing or subscription limits. No credentials or raw response payloads are logged.

## Install, test and release

Requires Pi 1.8.x. Install the released package with `pi install npm:@groeponline/openai-pi` **after publication**, or use this checkout as a local Pi extension. Test offline with `npm ci --ignore-scripts && npm test`. The real transport tests intercept network requests; they do not prove backend acceptance. Before promoting paid speed in production, run small approved requests on each intended account/model and compare terminal tiers, token throughput, quotas and billing. Verify native WebSocket paths separately.

To release, tag the exact `main` commit with its package version (`vX.Y.Z`), then dispatch `release.yml` on `main` with that tag. Publication requires npm trusted publishing for this repository and workflow; the workflow uses no npm token. If initial publication returns E404, verify that the npm organization owns the scope and that the package/trusted publisher is provisioned for this repository and workflow before retrying. Do not work around the error with a persistent npm token.
