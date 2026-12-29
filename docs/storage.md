# Local history and optional Langfuse

Pi uses `~/.pi/agent/openai-pi/history.sqlite` by default. Set `OPENAI_PI_DB` to
another database path or `off` before starting Pi for memory-only use.
For a persistent Pi opt-out across terminals and graphical launchers, create an empty
`~/.pi/agent/openai-pi/history.off` file before starting a session. Its presence
takes priority even over a configured database path. Pi checks the marker at session
start and stays in memory if it cannot check the path. Removing the marker restores
the environment/default choice on the next session. Nothing deletes an existing
database. This marker only controls this extension's Pi history, not Pi session files,
OpenCode or separate exporters.

The database is shared across projects of the same OS user. Set a separate path for isolated work.
The database is permission-restricted, not encrypted. SQLite may create WAL and SHM files.

Schema v4 stores observation time, provider ID, model ID, kind and a JSON payload:

- **sample**: input, output, cache reads and writes, reasoning counters when reported,
  response headers, first visible text and total time in milliseconds, outcome, task category, profile, reported cost, tool character counts, successful Bash and Codemode result lengths and a deduplication fingerprint, agent source, tool categories in call order and a short hash of the turn identifier used for pairing. The turn hash does not use prompt text. Imports can also retain tool families, error flags, prior outcome flags, database coverage and a subagent marker. Call IDs, arguments and raw database payloads are discarded.
- **decision**: baseline and measured totals, timings, rule threshold, decision, reason
  and omitted character counts per tool. No file names or tool arguments.

Custom IDs can identify an account locally. No prompts, completions, raw headers, keys,
emails from login claims, account quotas or file contents are copied into this database.
Pi manages its own transcript separately. Live records older than 30 days are pruned on open.
The `learned` table keeps the compiled archive baseline and a rolling recent baseline.
Each baseline stores per provider/task policies plus provider and global aggregates, so
an unseen task or provider can still use learned Bash and Codemode ceilings with
provenance. SQLite triggers invalidate them on import, enrichment or clearing, so the
26,000-row archive is not recomputed for every conversation. `/provider-data prepare`
builds it explicitly; `/flow default auto` stores the mode for new sessions. A session's
saved `/flow off` still wins. The OpenCode plugin reads the same `learned` snapshot with
a read-only connection and ignores older or expired revisions; it keeps no separate
database.
`/provider-data history` combines live and imported measurements from the latest 5,000 rows.
An explicit import keeps an archive until `/provider-data archive clear confirm` or a full clear.
Overlapping Pi measurements with the same timestamp, provider, model and token counts
count once in reports. Importing preserves an archived copy past the live retention window.
`/provider-data clear confirm` deletes local rows across all models. It does not erase
in-memory counters, the Pi transcript or data previously sent to a remote project.

## Automatic secret masking in Pi

The extension checks new prompt text, completed tool results (including structured
fields), finalized user and assistant text, replayed context and provider request
bodies. It replaces common tokens, credential assignments, authentication headers
in text, URL credentials, signed query parameters and private key blocks with
`[REDACTED]`. It filters before excerpting and before searching or slicing a
recalled result. Offsets refer to masked text. This runs independently of Flow.
`/provider-privacy` counts changed events; the same data can appear in several events.
It stores no match samples. Actual transport authorization is unaffected.

Patterns can miss unfamiliar, split or encoded values and can mask ordinary examples.
No binary or image scanning, no editing of existing sessions, and no guarantees for
live streams, other extensions, shell history, external logs, signed provider data,
or credentials in executed tool arguments. Use native login or a secret manager.
Never paste credentials into chat. The OpenCode V2 plugin applies the same patterns to plain prompt admission,
tool results, replayed context and outgoing messages and system text for context, title,
compaction and transient generation. Compaction and recall happen after masking, so
omitted-text originals kept in session memory are already masked. Prompts with mentions
are masked at dispatch to keep attachment offsets valid; their original input may persist
locally.

## Query through Pi's existing MCP tools

`/provider-data mcp` checks the current Pi tool list, including pending namespaces.
It reports the route, not a connectivity or permissions check. Pi owns its server
configuration, project trust, sign-in and tool exposure. The default server name
is `langfuse`; set `OPENAI_PI_LANGFUSE_MCP` for another server alias.

`/provider-loop advise langfuse` fills an empty Pi editor with a request for
aggregate trends over the past seven days. The agent can discover the actual tools
after you send the draft. It requests read-only behavior; tool permissions are
enforced by Pi and the server. No local history is inserted into this draft.
Use `/provider-loop advise` for the local comparison draft instead.

The extension checks for Pi codemode, deferred tool search and directly active
tools. An active `mcp` proxy is a fallback for adapter sessions. It never starts
another server or reads MCP credentials. MCP availability does not enable export.

## Bring your own Langfuse project

Set `LANGFUSE_BASE_URL` (your region or self-hosted instance), `LANGFUSE_PUBLIC_KEY`
and `LANGFUSE_SECRET_KEY` through the environment of the Pi process. Never put secrets
in chat, the repository or extension configuration. Use HTTPS or loopback HTTP.

1. Run `/provider-data preview` to check the destination and sample fields.
2. Run `/provider-data langfuse on` to enable export until the session ends.
3. Only future completed comparisons generate a [Langfuse OTLP span](https://langfuse.com/docs/observability/get-started).
   It contains random identifiers, time, a fixed name and numeric metrics plus decision.
   Provider, account and model identifiers are omitted. No history is uploaded.
4. `/provider-data status` shows the last delivery status. `/provider-data langfuse off`
   stops export and cancels pending requests. Failed exports are not retried.

The local loop does not require Langfuse. Export is a separate choice even with credentials present.
