# Provider performance

The Pi adapter listens to the existing request and message lifecycle. It hands numeric
samples to `src/core/performance.js`. A new host can call `createPerformanceReport()`,
pass `record({ provider, model, usage, stopReason, durationMs, firstTextMs })` once per
completed response and discard the report at session change. Pi and OpenCode use separate adapters.

Normalize `usage` into disjoint input, cacheRead, cacheWrite and output counters.
Leave unavailable counters absent. Reasoning is optional and is never added to output.
The report stores totals per provider/model without prompts, text, tokens of authentication
or request headers. No data leaves the process through the observer.

| Metric | Definition |
| --- | --- |
| Cached prompt | Sum of cache reads divided by all input, cache reads and cache writes. Unknown if any component is missing or the denominator is zero. |
| Headers | Mean time from the request hook to the last response headers seen before message end. Transports without this event are excluded. |
| First text | Mean time from the last request hook to the first nonempty text delta. Hidden thinking and tool calls do not count as text. |
| Total | Mean time from that hook to assistant message end, including network and generation. |
| Output tok/s | Sum of reported output tokens divided by summed end-to-end seconds for those samples. Includes waiting for the first token. |

Timing assumes one foreground stream per Pi session. A new request replaces the pending timer.
Failed or aborted responses, missing start events and mismatched providers do not contribute timing.
Only messages with accepted usage counters enter the report. Provider-reported zeroes are counted as reported.

To compare changes, replay the same workload with the same model, tools and output budget.
Compare cold starts separately from warm runs. Keep stable instructions and tool definitions
in the shared prefix and move changing context later where possible. Check cache reads and
first-text time together before assuming a cache benefit.

Additional providers need no registration for passive measurements. Keep vendor-specific
quotas, credentials and request changes in their own provider modules. The existing Codex
commands and startup subscription reads are separate from the passive report.

## Reading the suggestions

`/provider-insights` compares each provider/model with explicit starting thresholds:

- Cache: mean prompt ≥ 2,000 tokens and less than 25% of prompt tokens read from cache.
- Context: mean prompt ≥ 8,000 tokens, including cached context.
- Output: mean output ≥ 1,000 tokens.
- Latency: mean first text ≥ 1,500 ms and at least 60% of elapsed time spent waiting
  for text, using only responses with a first-text measurement.

Each rule requires three samples for that model. Missing counters suppress the corresponding
token rule. These are prompts for investigation. Different tasks, cache policies, model
reasoning, queueing and networks can all change the results. Uncached tokens include cache
writes and unique input; the extension cannot infer how many tokens could be saved.


## OpenCode V2

The local server plugin in `src/hosts/opencode` uses OpenCode's plugin runtime
and the same counters and recommendations as Pi. Add the absolute directory path
to the existing `plugins` array of an OpenCode V2 configuration:

```json
{ "plugins": ["/path/to/openai-pi/src/hosts/opencode"] }
```

Ask the agent to call `provider_performance` to see the current session's
completed steps, context optimization counters and learned baseline status; omitted
text is available through `provider_recall`. Both are exposed through OpenCode's Code
Mode tool catalog (`tools.provider_performance` and `tools.provider_recall` inside
`execute`) and follow normal OpenCode permissions. Collection starts at plugin load.

The same plugin adapts each model request without changing the stored session:

- A user prompt is classified locally as general, lookup, build or analysis. The profile
  follows the same rules as Flow auto; general sessions under estimated context pressure
  switch to lean.
- The read-only learned reader shares Pi's SQLite `learned` snapshot when present and
  never creates, migrates or writes that database. Without a snapshot it uses the same
  profile default ceilings. Resolution follows the same exact → provider aggregate →
  global aggregate chain.
- Successful shell and Codemode results larger than their per-result limit become
  diagnostic excerpts; the limit is fixed on first sight so later task changes never
  re-cut a cached prefix. Otherwise, when the request exceeds the profile text target,
  older read/search/MCP results are trimmed to a fixed simple excerpt. Repeated identical
  read-only results are replaced by a recall marker. Originals are retained only in
  memory for the current session, after masking, and the stored transcript keeps the
  full results.
- Masked hooks filter plain prompts, model requests and tool results; see
  [coverage](storage.md). Step boundaries and the first visible text delta are observed
  without retaining content.

This adapter does not replay old sessions or select accounts. Pi users need no OpenCode
dependencies.
