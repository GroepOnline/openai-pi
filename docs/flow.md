# Flow in Pi

Open `/flow` for the menu. Use `/flow live` to toggle a widget or `/flow status` for a
snapshot. The widget shows current context and model statistics alongside cumulative
session cost estimates and omitted characters across requests. A result may occur in
many requests. Omitted characters measure request text, not billable tokens.

## Learn from an archive

Pass a Drive ZIP directly, without extracting anything:

```text
/provider-data scan "~/Downloads/sessions.zip"
/provider-data import "~/Downloads/sessions.zip"
/provider-data replay "~/Downloads/sessions.zip"
```

The importer recognizes Pi sessions, Claude Code transcripts, Codex rollouts and
Antigravity planner transcripts from JSONL records. Other ZIP members are skipped.
It reads streams directly; the archive stays in place. Only Pi results enter Bash replay.
Overlapping exports are merged by session and message ID, including any extra
messages in a later copy. For multi-part Drive downloads, import each standalone ZIP.
For an extracted export, use:

```text
/provider-data scan "~/Downloads/sessions"
/provider-data import "~/Downloads/sessions"
/flow outcomes
```

Directory scans read loose JSONL files and UUID-named Antigravity database snapshots.
You can also pass one exported .db file. Use closed snapshots only. Files with a
nonempty WAL or rollback journal are skipped. The importer opens snapshots in
immutable, read-only mode. It recognizes the observed step format 0 and skips
unrecognized binary fields. The binary layout is inferred from matching JSONL
exports and can change. Direct ZIP scans still read only JSONL members.

An import after a ZIP can add tool outcomes, subagent markers and missing model
labels to existing rows. The preview counts only new responses. A database-only
response has no inferred model name and uses the general task category.
The importer reads adjacent subagent descriptors when importing a directory.
It does not interpret missing descriptors as evidence that the main agent ran a task.

A read-only B2 or Restic mount works
like any other directory; select the specific sessions path to keep reads small.
The extension uses the filesystem and needs no cloud credentials.

Use the original Pi JSONL files. A text export usually lacks token counters.
The path defaults to the current Pi agent's sessions directory. Example for a
locally mounted or synchronized Drive folder:

```text
/provider-data scan "/path/to/Drive/Pi sessions"
/provider-data import "/path/to/Drive/Pi sessions"
/provider-data replay "/path/to/Drive/Pi sessions"
```

The other agents appear as separate providers in cross-provider comparisons.
They do not become Pi routing targets. Claude assistant blocks are grouped by message
ID. Codex uses individual usage records or, for older rollouts, changes in cumulative
snapshots with the last usage counters. Antigravity matches short and full records
on time, step and token counts. This is a heuristic; missing fields remain unknown.

Scan previews new archive rows. Import walks subdirectories, follows each entry's
parent for task attribution, skips malformed lines and deduplicates measurements.
Tool totals in the preview cover all scanned files. Replay applies the current limits
to each successful single-text Bash result once per session entry in this scan. It uses the inferred task without live context pressure. It never runs commands
from the archive or contacts a model. A sync client may download files as it reads them.
See [local storage](storage.md) for retention and deletion.

## Tool failures and delegation

Use `/flow outcomes` to see error counts per source and tool family. Each result
is linked to a requested tool by call ID. The follow-up columns compare errors
after a prior error and after a prior success. Only consecutive responses with
one matching tool family and no intervening user message qualify. Arguments may
have changed. A diagnostic command returning a nonzero status can be intentional.
These counts do not measure successful task completion. Subagent totals cover
only positively matched Antigravity descriptors and database snapshots.

With Flow enabled, a repeated missing path, missing command or timeout can trigger
a local recovery suggestion. Two consecutive matching failures are required
within a user turn. Flow also checks imported history for the same tool family:
at least 30 follow-ups after errors, 30 after successes and a gap of at least five
percentage points in subsequent error rates. The notice shows counts and does
not rerun tools. No error text is retained.

## Learn tool habits

Use `/flow patterns [general|build|analysis|lookup]` to compare output tokens per
tool call. Flow groups results by source, provider, model, task category and tool
family. A pair requires both individual and grouped calls in one user turn.
Each turn gets one vote based on its median output per requested tool. Only
homogeneous responses of up to twelve calls are eligible.

With a profile active, Flow can add a short built-in hint for independent reads,
searches or read-only checks. It requires ten paired turns, lower output per call
in at least 80% of those turns, and a median reduction of at least 15%. A majority
of eligible groups must agree. See `/flow why` for the sources. Hints contain no
historical instructions. Differences in complexity, failed calls and output quality
can still affect the comparison. Live measurements refresh it every 20 observations.

## Choose a profile

| Command | Reasoning when supported | Tool text target | Bash cap per new result | Codemode cap per new result |
|---|---|---:|---:|---:|
| `/flow lean` | low | 12,000 | 3,000–6,000 | 4,000–12,000 |
| `/flow build` | medium | 36,000 | 6,000–10,000 | 8,000–24,000 |
| `/flow deep` | high | 90,000 | 12,000–20,000 | 16,000–48,000 |

`/flow auto` classifies Dutch and English prompts with local keyword rules. Lookups
use lean, analysis uses deep, and implementation and general tasks use build. General
tasks switch to lean at 80% context occupancy. Flow injects one stable guideline for
`auto`, so switching task profiles does not rewrite the cached system prefix. Use a
fixed profile for mixed tasks.
The compiled baseline is stored in SQLite. It is rebuilt only after an import, enrichment,
clearing or expiry of the recent window, not on each session. `/flow default auto` applies
the learned profiles to new sessions. `/flow budget 24000` overrides the soft target in
characters; `/flow budget auto` resets it.
The independent Bash and Codemode caps use the 90th percentile of successful result
lengths rounded up to 500 characters within the profile range, or the upper bound before
20 successful samples. Bash and Codemode are resolved separately with provenance:
recent exact provider/task history wins, then exact archive history, then recent and
archive provider aggregates, then recent and archive global aggregates, then profile
defaults. A candidate needs at least 20 calls. `/flow learn [lookup|build|analysis|general]`
shows both limits, sample counts, excess characters and the origin (`/flow why` also shows it).

Flow keeps the beginning and end of long Bash and Codemode output and selects
diagnostic lines (errors, failures, warnings, exit codes and similar) from the middle.
The per-result cap is fixed on first sight in the session: a later task or profile change
cannot re-cut a result that is already part of the cached prefix. Turning Flow off
restores full results in the request view. Older read, search and MCP results may be
shortened when over budget. Failed calls and mixed content are left intact. Pi keeps
the full result after secret masking. See `/provider-privacy`. The agent can call
`flow_recall` with the marked ID and a literal query or offset to retrieve a range.
If you restrict Pi's tools, allow `flow_recall` for excerpts and `provider_performance`
for agent access to the current provider's measurements. With codemode available,
Flow hides eligible callable MCP declarations that have no separate prompt guidelines.
For lean mode it can stop a warm-up whose expected benefit does not cover its cost.

## Pick a model

- `/flow session [task]` compares up to 500 recent session responses. `/flow history [task]`
  uses local history for the current provider. `/flow compare [task]` compares across
  providers for the specified or current task. These are observational comparisons;
  time and output length do not measure answer quality. Costs can be catalog estimates.
- `/flow models` opens Pi's scoped model picker for this provider. Select a model, then
  `/flow bind deep` to use it on deep tasks. Use `/flow unbind deep` to remove that binding.
- `/flow route speed|throughput|input|cost|off` requests automatic routing inside the
  active provider and allowed model list, when a profile is enabled. Explicit bindings
  take precedence. Flow compares median duration, inverse output rate, average uncached
  input or average positive reported cost per response. It needs five eligible samples
  per model including the current one for the same task and a 15% lower score to switch.
  Routing can change the price, capabilities and cache state. `/flow why` explains the choice.
- `/flow tools` breaks down time, volume and errors. `/flow cache` shows drops and warm-up
  decisions. `/flow advise` drafts a request in an empty editor for review.

Pi saves profile settings, widget choice, routing goal and bindings as session entries.
They resume with the branch. `/flow off` stops profile-driven changes and restores the
initial thinking preference. The selected model stays active. The separate
`/provider-loop` experiment and `/account auto` have their own controls.
