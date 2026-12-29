# OpenAI Pi

Use Pi session history to tune context, choose models and compare cache reuse, latency
and throughput. Pi and the optional OpenCode V2 plugin compact oversized tool results,
recover omitted text on demand and learn result limits from the persisted local baseline.

## Start

Install this checkout with `pi install /path/to/this/checkout` after `npm ci --ignore-scripts`.
Run `/reload`, then `/provider-usage`. Model selection, credentials and billing stay with Pi.
Local history is enabled by default. Set `OPENAI_PI_DB=off` or create an empty
`~/.pi/agent/openai-pi/history.off` before launching Pi to use memory only
([storage options](docs/storage.md)). The learned baseline is compiled once and reused
by later sessions. `/flow default auto` enables context changes for new sessions;
automatic account selection and Langfuse export remain separate opt-ins.

For a prepared tarball, extract it into a permanent directory and use
`pi install /absolute/path/to/the/extracted/package`. The package includes its
ZIP reader. Pi supplies the provider registry. The optional OpenCode V2 server
plugin lives under `src/hosts/opencode` ([installation](docs/architecture.md)).

## Automatic secret masking

Pi and the OpenCode V2 adapter mask recognizable secrets by default, including when Flow is off. Check
`/provider-privacy` for aggregate counts. Read [coverage and limitations](docs/storage.md)
before using sensitive material. Sign in through Pi's own login UI.

## Flow in Pi

1. Run `/provider-data scan` for a preview, then `/provider-data import` to learn from
   local Pi sessions or a mixed archive of Pi, Claude Code, Codex and Antigravity JSONL sessions. Both commands also accept a directory, a single JSONL file or a Google Drive ZIP.
2. Try `/provider-data replay` to compare how much Bash text the profiles would omit.
   The first `/provider-data prepare` compiles the archive once; later sessions read it.
   Learned Bash and Codemode limits fall back from exact provider/task history to provider
   and global aggregates; `/flow learn` shows the limits and their origin.
3. Open `/flow` or run `/flow auto` and `/flow live`. Use `/flow default auto` to apply
   the learned limits to new sessions. Ask a question, then use
   `/flow why`, `/flow tools` and `/flow cache` to inspect the result.
4. Inspect tool habits with `/flow patterns build` and tool errors with `/flow outcomes`. Extracted directories can include Antigravity database snapshots.
5. Compare models with `/flow compare build`. Optionally use `/flow route speed`
   to let Pi choose within the active provider based on historical response times.

See [profiles, budgets and model selection](docs/flow.md) for all commands.

## Account picker

Use Pi's `/login` to configure accounts. Run `/account` to choose a signed-in account
for the current model in Pi. The picker keeps the same model ID and API, including
`-fast` aliases. Use `/account work` for a named OpenAI slot or pass a full provider ID.
`/account name Studio` labels the current account; `/account name reset` clears the override.

OpenAI API and Codex logins are separate groups. For other providers, select the
first login and run `/account link zai-work` to group another configured Pi ID with
the same model and API. Remove it with `/account unlink zai-work`. You can also group
Pi provider IDs in `~/.pi/agent/openai-pi.json`, for example:

```json
{
  "pools": { "zai": ["zai", "zai-work"] },
  "names": { "zai": "Personal", "zai-work": "Studio" }
}
```

Reload after editing. Group only IDs belonging to the same provider. These labels
appear in the picker. Other providers keep their existing Pi registration and credentials.

### Codex quota selection

- `/codex-usage live`: refresh ChatGPT subscription limits using Pi's existing OAuth login.
- `/account best`: choose once using the most headroom observed in the last five minutes.
- `/account auto`: opt in for this session. At a reported limit, the next run may use
  another signed-in Codex account from the displayed group, including for existing conversation
  context. Enable this only if every listed account is appropriate for the conversation.
  Both readings must be recent. If a limit is reported and no recent alternative is available,
  stale candidates are refreshed once for that observation. No polling or replay of failed requests.
- `/account manual` or a manual picker choice turns auto off. Pi may restore a selected
  model when resuming history; automatic selection itself resets on session start.

## Data

SQLite is local by default. See [storage and consent](docs/storage.md) for what is recorded,
how to disable history, and how to opt in to your own Langfuse project for this session.
Use `/provider-data history` for local trends or `/provider-data preview` to inspect export fields.

Use `/provider-data mcp` to inspect Langfuse tool availability in Pi.
`/provider-loop advise langfuse` drafts a read-only analysis request in the editor.
This uses Pi's MCP connection independently of the optional telemetry exporter.

## Optimization loop

Run `/provider-loop start` in Pi with a selected model. Continue working normally.
The [loop](docs/loop.md) measures three responses, watches for identical read, search and directory results,
then compares cache reuse, first-text latency and throughput in groups of three.
It only shortens duplicate tool results in the outgoing context. The original Pi transcript stays intact.

- `/provider-loop status` or `graph`: show progress or transitions.
- `/provider-loop json`: inspect measurements and recent decisions.
- `/provider-loop advise`: draft a question using recent measurements in the Pi editor. Review before sending.
- `/provider-loop stop`: stop modifying context immediately for future requests.

## Performance

**Find optimization opportunities.** After three or more responses from one model, run `/provider-insights` for evidence and suggested experiments around cache reuse, large prompts, long outputs and slow first text. Use `/provider-insights json` for structured findings. Your prompts, model and billing settings stay unchanged.

**Across providers.** Run `/provider-usage` to compare cache reuse, first-text latency, total latency and output tokens/s per model this session. `/provider-usage json` includes sample counts. These commands use local Pi events only. Missing measurements show as `?` or `null`.

## OpenAI and Codex

Run `/model` and select `openai/<model>-fast` or `openai-codex/<model>-fast` to request priority on the original Responses model. Fast is a local selector, not another upstream model. Priority may cost more and is subject to account and model eligibility. Select the ordinary model for standard service; if you previously enabled the manual override, also run `/codex-fast off`.

**Accounts.** Native providers keep their existing credentials. In addition, each offers independent `personal` and `work` logins, e.g. `openai-codex-work/<model>-fast`. Use Pi’s `/login` for the intended provider. Named `openai-*` slots use API keys; named `openai-codex-*` slots use ChatGPT OAuth. Named API-key slots require their own stored key and do not inherit `OPENAI_API_KEY`. To choose other slot names, start Pi with e.g. `OPENAI_PI_ACCOUNTS=studio,client pi`. Names are credential identifiers: changing a name does not move its login. Automatic switching is opt-in. Login stays in Pi.

A slot name is a label, not an account: `/codex-usage` and `/codex-accounts` decode the stored access token and show the real `email (plan)` behind every slot, and signed-in providers (both native `openai-codex` and named slots) are named after the linked account's email (e.g. `info@example.com`) in `/model` and `/login` so accounts are never confused. Customize provider display names via `OPENAI_PI_PROVIDER_NAMES` (comma-separated `key=value` pairs or JSON keyed by provider id, email, or slot, e.g. `OPENAI_PI_PROVIDER_NAMES="openai-codex=Personal,work=Client A"`), `OPENAI_PI_PROVIDER_NAME_FORMAT` (placeholders: `{email}`, `{slot}`, `{base}`, `{id}`, `{plan}`), or directly in Pi with `/codex-name <name>`, `/codex-name <provider|slot> <name>`, `/codex-name list`, `/codex-name format <tpl|reset>`, or `/codex-name reset` — changes persist automatically in `~/.pi/agent/openai-pi.json` (override path with `OPENAI_PI_CONFIG`). Named slots without their own login are hidden from `/model` at session start; after `/login`, run `/codex-accounts` (or `/codex-accounts refresh`) to discover new logins, update names, detect duplicate logins across slots, and see which account has the most quota headroom without restarting Pi.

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

**Checks.** Test offline with `npm ci --ignore-scripts && npm test`. The cache tiers are checked against Pi's own `getPromptCacheTtlMs`, not a copy of it, so a Pi release that reads them differently fails the test instead of silently dropping cache warming.

**Release.** Tag the exact `main` commit with its package version (`vX.Y.Z`) and push the tag (or dispatch `release.yml` on that tag ref). The workflow runs the Node 22.19.0 / 24 test + benchmark suite, verifies the tag matches `package.json` and sits on `origin/main`, publishes idempotently to npm via `NPM_TOKEN` (keeping `id-token: write` ready for OIDC trusted publishing), packs an immutable `.tgz` + `SHA256SUMS`, verifies uploaded GitHub Release asset SHA-256 digests before un-drafting the release, and syncs Linear when `LINEAR_ACCESS_KEY` is configured. Dispatching `release.yml` with `inputs.tag` backfills GitHub Release evidence for an existing `vX.Y.Z` tag without re-publishing to npm.

## OpenCode V2

The optional [OpenCode V2 plugin](docs/architecture.md#opencode-v2) exposes
`provider_performance` for current-session metrics and advice, classifies prompts into
workloads and compacts oversized shell, Codemode and repeated read-only results in the
outgoing request without changing stored sessions. It reads Pi's compiled baseline
read-only from SQLite when present, or uses the same defaults. Omitted text stays
retrievable through `provider_recall` (through OpenCode's Code Mode `execute` tool).
The plugin is independent of the Pi account picker and optimization loop.

## Development

Pi loads `index.js`. Keep that entry point and the `usage.js` and `pi-ai.js` imports stable.
Implementation modules import each other directly under `src/`:

- `core/` aggregates tokens and performance samples independently of the host.
- `hosts/pi/` connects session events, provider loading, display names and commands to Pi.
- `providers/openai/` handles OpenAI model slots, credentials, priority and quota parsing.

See [architecture and measurement rules](docs/architecture.md) before adding a host or provider.

Run `npm test` for behavior and `npm run bench:check` for the quota performance checks.

## Automated releases & npm publishing

- **Push to `main`:** `.github/workflows/release.yml` runs the Node 22.19.0 / 24 test matrix, benchmark check (`npm run bench:check`) and package manifest check (`npm run verify:pack`). On success, it resolves the release tag via `scripts/resolve-release-version.mjs` (using `package.json` when untagged, or auto-bumping the next patch above the highest `v*` tag), pushes the tag on the exact `main` commit, packs `.tgz` + `SHA256SUMS`, verifies uploaded asset digests with `scripts/verify-release-assets.mjs`, publishes the GitHub Release, and invokes `.github/workflows/publish-npm.yml`.
- **GitHub Release to npm:** `.github/workflows/publish-npm.yml` triggers on both `release: [published]` and `workflow_call` from `release.yml`. It authenticates to `https://registry.npmjs.org` via the GroepOnline organization secret `NPM_TOKEN` (`NODE_AUTH_TOKEN`) and runs `scripts/npm-publish.sh` idempotently.
