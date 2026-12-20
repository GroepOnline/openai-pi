# OpenAI Pi

Run `/model` and select `openai/<model>-fast` or `openai-codex/<model>-fast` to request priority on the original Responses model. Fast is a local selector, not another upstream model. Priority may cost more and is subject to account and model eligibility. Select the ordinary model for standard service; if you previously enabled the manual override, also run `/codex-fast off`.

**Accounts.** Native providers keep their existing credentials. In addition, each offers independent `personal` and `work` logins, e.g. `openai-codex-work/<model>-fast`. Use Pi’s `/login` for the intended provider. Named `openai-*` slots use API keys; named `openai-codex-*` slots use ChatGPT OAuth. Named API-key slots require their own stored key and do not inherit `OPENAI_API_KEY`. To choose other slot names, start Pi with e.g. `OPENAI_PI_ACCOUNTS=studio,client pi`. Names are credential identifiers: changing a name does not move its login. No automatic account switching or OAuth.

A slot name is a label, not an account: `/codex-usage` decodes the stored access token and shows the real `email (plan)` behind every slot, and signed-in providers (both native `openai-codex` and named slots) are named after the linked account's email (e.g. `info@example.com`) in `/model` and `/login` so accounts are never confused. You can customize provider display names via `OPENAI_PI_PROVIDER_NAMES` (comma-separated `key=value` pairs or JSON keyed by provider id, email, or slot, e.g. `OPENAI_PI_PROVIDER_NAMES="openai-codex=Personal,work=Client A"`), `OPENAI_PI_PROVIDER_NAME_FORMAT` (placeholders: `{email}`, `{slot}`, `{base}`, `{id}`, `{plan}`), or at runtime with `/codex-name <name>`, `/codex-name <provider|slot> <name>`, or `/codex-name reset`. Named slots without their own login are removed from `/model` at session start and reappear after `/login`; restart the session after signing a slot in.

**Footer.** The extension publishes one status key, `codex`, holding the selected account's quota as plain text (`work 5h 0% · 7d 16%`): no ANSI, no leading `[`, because that is exactly the form Pi's footer and Wishcraft's extension statuses render. It is fed by whatever already happened — one live read per signed-in Codex account at session start, the live command, and the headers of requests you make (`x-codex-<window>-used-percent` and `-window-minutes`, so the window sizes are the ones the API reports rather than the `5h`/`7d` defaults) — so there is still no polling loop. It clears when the selected model is not a Codex account.

In Wishcraft the value can stay in the shared extension statuses or get its own segment. A dedicated segment in `settings.json` (verified against Wishcraft's own normalizers: it renders once, right row after `time`):

```json
{ "powerline": { "customItems": { "codex": { "statusKey": "codex", "position": "right", "color": "accent" } } } }
```

**Usage.** `/codex-usage` shows timestamped, per-provider observations from actual response headers: subscription percentages; when reported, remaining API requests/tokens; and credits and a reached limit (`credits left: 1234`, `credits unlimited`, `no credits`, `limit reached: primary`). Rate limits are not API balance or spend. WebSocket responses may not report headers. `/codex-usage live` reads the subscription limits of **every signed-in Codex account** from ChatGPT in one shot — window size, percent used, reset time, and a reached limit — and never sends a model prompt. Accounts it cannot read are reported per slot. No background polling. Restart the session when reassigning a slot. `/codex-usage json` shows versioned current-session observations (typed quota dimensions, source, timestamp, and token counts) locally; it performs no network request and emits no central telemetry. Missing observations are null, not zero.

**Caching and tokens.** Every OpenAI model the extension offers declares both prompt-cache tiers: five minutes for the short one — Pi's conservative end of OpenAI's published range — and the lifetime of the long one, 24 hours, or 30 minutes for a model that accepts `prompt_cache_options.ttl`. Pi picks that wire form from the model's own compatibility flag, so the declared tier follows the same flag; without it Pi would have no lifetime for long retention and quietly stop warming the cache when `PI_CACHE_RETENTION=long` is set. With both tiers declared, Pi's cache warming and cache-miss notices apply to OpenAI in either mode. Named slots share the session's cache key with the native provider, so switching between a slot and the native model, or between a model and its `-fast` alias, keeps the cached prefix. `/codex-usage` adds per account: the share of prompt tokens served from cache, prompt, output and reasoning token counts, and the number of requests in this session. A warm request costs one cached read of the prompt; Pi sends it only when it expects to save more than it spends.

**Cost.** `npm run bench` measures what the extension adds to a live session, median of seven rounds of five thousand iterations, on a busy laptop:

| path | median |
|---|---|
| one response, parsed and rendered | 3.3 µs |
| one response, headers to typed observations | 2.4 µs |
| end-to-end through a wrapped slot's `onResponse` | 15.3 µs |
| one message of token accounting | 0.5 µs |
| footer text per status publish | 0.5 µs |
| snapshot of twelve accounts | 8.4 µs |

Against a request that takes hundreds of milliseconds, none of that is where time goes, and the numbers say what *not* to optimise: building the four header patterns per call costs 0.4 µs, so compiling them at module load was a readability change, not a speed fix. `npm run bench:check` runs the same cases with 10-20x headroom and fails on a regression, in CI next to the tests.

**Pi versions.** The extension reads the provider modules of the Pi release it runs on (from `PI_MANAGED_INSTALL_ROOT` and that install's `current-version`), so a Pi upgrade needs no reinstall and cannot leave it pointing at an older copy. Pi 1.9.x or newer is required; outside a managed install the `@earendil-works/pi-ai` peer dependency is used. If neither resolves, loading fails with the paths it tried instead of silently dropping the extension.

**Install.** `pi install /path/to/this/checkout` adds the checkout as a Pi package and keeps it on its `main`, so Pi loads `index.js` from the working tree and a `git pull` is the update. Test offline with `npm ci --ignore-scripts && npm test`. The cache tiers are checked against Pi's own `getPromptCacheTtlMs`, not a copy of it, so a Pi release that reads them differently fails the test instead of silently dropping cache warming.

**Release.** Tag the exact `main` commit with its package version (`vX.Y.Z`) and push the tag (or dispatch `release.yml` on that tag ref). The workflow runs the Node 22.19.0 / 24 test + benchmark suite, verifies the tag matches `package.json` and sits on `origin/main`, publishes idempotently to npm via `NPM_TOKEN` (keeping `id-token: write` ready for OIDC trusted publishing), packs an immutable `.tgz` + `SHA256SUMS`, verifies uploaded GitHub Release asset SHA-256 digests before un-drafting the release, and syncs Linear when `LINEAR_ACCESS_KEY` is configured. Dispatching `release.yml` with `inputs.tag` backfills GitHub Release evidence for an existing `vX.Y.Z` tag without re-publishing to npm.
