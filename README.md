# OpenAI Pi

Run `/model` and select `openai/<model>-fast` or `openai-codex/<model>-fast` to request priority on the original Responses model. Fast is a local selector, not another upstream model. Priority may cost more and is subject to account and model eligibility. Select the ordinary model for standard service; if you previously enabled the manual override, also run `/codex-fast off`.

**Accounts.** Native providers keep their existing credentials. In addition, each offers independent `personal` and `work` logins, e.g. `openai-codex-work/<model>-fast`. Use Pi’s `/login` for the intended provider. Named `openai-*` slots use API keys; named `openai-codex-*` slots use ChatGPT OAuth. Named API-key slots require their own stored key and do not inherit `OPENAI_API_KEY`. To choose other slot names, start Pi with e.g. `OPENAI_PI_ACCOUNTS=studio,client pi`. Names are credential identifiers: changing a name does not move its login. No automatic account switching or OAuth.

A slot name is a label, not an account: `/codex-usage` decodes the stored access token and shows the real `email (plan)` behind every slot, and a signed-in slot is named `OpenAI Codex (work · info@example.com)` in `/model` so two accounts are never confused. Named slots without their own login are removed from `/model` at session start and reappear after `/login`; restart the session after signing a slot in.

**Footer.** The extension publishes one status key, `codex`, holding the selected account's quota as plain text (`work 5h 0% · 7d 16%`): no ANSI, no leading `[`, because that is exactly the form Pi's footer and Wishcraft's extension statuses render. It is fed by whatever already happened — one live read per signed-in Codex account at session start, the live command, and the percentage headers of requests you make — so there is still no polling loop. It clears when the selected model is not a Codex account.

In Wishcraft the value can stay in the shared extension statuses or get its own segment. A dedicated segment in `settings.json` (verified against Wishcraft's own normalizers: it renders once, right row after `time`):

```json
{ "powerline": { "customItems": { "codex": { "statusKey": "codex", "position": "right", "color": "accent" } } } }
```

**Usage.** `/codex-usage` shows timestamped, per-provider observations from actual response headers: subscription percentages and, when reported, remaining API requests/tokens. Rate limits are not API balance or spend. WebSocket responses may not report headers. `/codex-usage live` reads the subscription limits of **every signed-in Codex account** from ChatGPT in one shot — window size, percent used, reset time, and a reached limit — and never sends a model prompt. Accounts it cannot read are reported per slot. No background polling. Restart the session when reassigning a slot.

**Caching and tokens.** Every OpenAI model the extension offers declares a five-minute prompt-cache lifetime, Pi's conservative end of OpenAI's published range, so Pi's cache warming and cache-miss notices apply to OpenAI as well. Named slots share the session's cache key with the native provider, so switching between a slot and the native model, or between a model and its `-fast` alias, keeps the cached prefix. `/codex-usage` adds per account: the share of prompt tokens served from cache, prompt, output and reasoning token counts, and the number of requests in this session. A warm request costs one cached read of the prompt; Pi sends it only when it expects to save more than it spends.

**Pi versions.** The extension reads the provider modules of the Pi release it runs on (from `PI_MANAGED_INSTALL_ROOT` and that install's `current-version`), so a Pi upgrade needs no reinstall and cannot leave it pointing at an older copy. Pi 1.9.x or newer is required; outside a managed install the `@earendil-works/pi-ai` peer dependency is used. If neither resolves, loading fails with the paths it tried instead of silently dropping the extension.

**Install.** Install the released package with `pi install npm:@groeponline/openai-pi`, or use this checkout as a local Pi extension. Test offline with `npm ci --ignore-scripts && npm test`. To release, tag the exact `main` commit with its package version (`vX.Y.Z`), then dispatch `release.yml` on `main` with that tag. Publication requires npm trusted publishing for this repository and workflow; the workflow uses no npm token.
