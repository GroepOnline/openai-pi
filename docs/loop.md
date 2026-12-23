# Context optimization loop

```mermaid
flowchart LR
  baseline -->|3 responses| watch
  watch -->|new repeated tool result| trial
  trial -->|within thresholds| monitor
  monitor -->|within thresholds| monitor
  monitor -->|regression| rollback
  trial -->|regression| rollback
```

The loop starts off. Start it on the account and model you intend to use.
It pauses for other provider IDs or models. Account selection remains separate:
the loop cannot switch accounts, enable priority or send requests. Session and
branch changes disable optimization. Stopping restores full context on future calls.

Only successful, single-text `read`, `grep`, `find` and `ls` results of at least 1,024 characters with
identical call arguments and identical text qualify. The first occurrence stays;
later duplicates get a short marker. Full reads already observed by the loop stay
in place to avoid rewriting the cached prefix. Pi's original messages are untouched.
Changing context may still affect model quality or invalidate a cache.

Three successful assistant messages with reported usage form the baseline.
Every three successful responses with shortened input are compared to that baseline.
Future edits stop if cache share drops by more than 15 percentage points, mean
first-text time exceeds 1.5 times baseline plus 500 ms, or end-to-end output rate
drops by more than 35%. Only available metrics are compared. These are conservative
signals from different requests, not controlled experiments. Characters omitted
count across requests; they are neither token nor cost estimates.

The local SQLite database records each completed comparison as a row containing model
and provider IDs, aggregate counters and a decision. No file paths, text, tool
arguments or credentials are recorded by the loop. Status uses up to five recent
comparisons for the selected provider and model. The advice draft uses at most two and is
never submitted automatically. After a rollback, the next explicit start on the same provider and model uses a 4,096-character minimum to target larger repeats. No model calls are required to run the loop.
