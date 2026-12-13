# What the Codex and ChatGPT data offers this extension

Analysis of every Codex/ChatGPT data store on this laptop (`~/.codex`,
`~/.codex-community`, `~/.config/Codex`, `~/.config/Codex-Community`,
`~/.cache/codex-runtimes`), carried out to find what the extension is missing.
Only the findings that changed code are bolded.

## What the data is

**Rollouts** (`~/.codex/sessions/**/*.jsonl`) are the richest source: one JSON
object per line, tagged by `type`.

| Record | Carries |
|---|---|
| `session_meta` | `originator: "Codex Desktop"`, `cli_version`, `model_provider: "openai"`, workspace roots, `base_instructions` |
| `turn_context` | model id (`gpt-6.3-astra`), `effort`, approval policy, permission profile, sandbox policy |
| `token_count` / `token_usage_record` | `input_tokens`, `cached_input_tokens`, `cache_write_input_tokens`, `output_tokens`, `reasoning_output_tokens`, plus `rate_limits` |
| `compacted` | the replacement history when a session compacts |

`rate_limits` next to every token count:

```json
{"limit_id":"codex","limit_name":null,
 "primary":{"used_percent":0,"window_minutes":300,"resets_at":1797160140},
 "secondary":{"used_percent":16,"window_minutes":10080,"resets_at":1797717561},
 "credits":{"has_credits":false,"unlimited":false,"balance":null},
 "individual_limit":null,"spend_control_reached":null,
 "plan_type":"team","rate_limit_reached_type":null}
```

Two things matter there that no network call is needed for: `window_minutes`
(the real 300 / 10080 sizes) and `plan_type` (`team`, matching the JWT claim).

**Prompt caching is already saturated.** Over all rollouts: 97.9% of 363.6M prompt
tokens were served from cache (12-06: 99.0%, 12-13: 95.8%). Nothing to add.

**Headers the app-server reads** (`strings` on `resources/codex`, names built per
window): `x-codex-<window>-used-percent`, `x-codex-<window>-window-minutes`,
`x-codex-<window>-reset-at`, `x-codex-limit-name`, `x-codex-credits-has-credits`,
`x-codex-credits-unlimited`, `x-codex-credits-balance`,
`x-codex-rate-limit-reached-type`, `x-codex-promo-message`, `x-reasoning-included`.
Requests carry `prompt_cache_key` and `prompt_cache_retention`, and `service_tier`
with its plural table, which is what the `-fast` alias maps onto.

## What changed here

**Window sizes from the response headers.** `headerWindows` read only the
percentages, so the footer fell back to the hardcoded `5h`/`7d` labels until
someone ran `/codex-usage live`. The app reads
`x-codex-<window>-window-minutes` off the same response; so does the extension now,
and the footer is right from the first request without a network read.

**Credits, a reached limit, window sizes and reset times.** Only the headers
report `x-codex-credits-{has-credits,unlimited,balance}`,
`x-codex-rate-limit-reached-type` and `x-codex-<window>-reset-at`. One parser
(`quotaObservation`) now turns a whole response header set into typed dimensions —
`subscription-used`, `subscription-window`, `subscription-resets-at`,
`rate-limit-remaining`, `subscription-limit-reached`, `credits-remaining`,
`credits-unlimited` — and `describeQuota` renders the text `/codex-usage` prints
(`credits left: 1234`, `credits unlimited`, `limit reached: primary`,
`primary resets in 1h`). Both ride the existing `onResponse` path, so there is
still no polling, and `/codex-usage json` carries the same values as typed
observations.

Both have tests in `test/headers.test.js`.

## What the data says not to build

- **No local response cache or proxy.** 97.9% is a saturated cache; a second layer
  in front of it can only cost latency.
- **No background polling for quota.** Every number above arrives with a request
  the session already makes. The one place a read is unavoidable is the very first
  footer *before* any request, which is why the single startup read stays.
- **No prompt reshaping.** The prefix is what the cache is keyed on. Any per-turn
  variation at the head of the prompt (clock, environment dump) turns 98% hits into
  misses; the app sends `prompt_cache_key` and lets retention do the work.

## Left unused, deliberately

- `x-codex-limit-name`: the plan and the limit id already come from the JWT and
  the subscription endpoint.
- `x-codex-promo-message`: promotional text does not belong in a footer.
- `spend_control_reached` / `individual_limit`: null on this account; adding a field
  for a state nobody reaches is speculative.
- `x-models-etag` / `x-reasoning-included`: model-catalog caching and reasoning
  replay belong to Pi's provider layer, not to a wrapper that only renames slots.
