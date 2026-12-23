// Compare homogeneous tool calls within one source, model and workload.
// The unit is output tokens per requested tool, never task completion or quality.
const hints = {
  read: "Group independent, bounded file reads in one response when the ranges are already known.",
  search: "Group independent searches in one response and request only relevant matches.",
  shell: "Group independent read-only shell checks in one response. Keep dependent steps separate.",
  code: "Use a single tool turn for independent read-only queries when the host permits batching.",
};

function median(values) {
  const sorted = values.sort((a,b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return Math.round((sorted[mid] + sorted[(sorted.length - 1) >> 1]) / 2 * 10) / 10;
}

export function learnPractices(records) {
  const groups = new Map(), sources = new Map(), failures = new Map();
  const delegation = { responses: 0, output: 0, calls: 0, errors: 0, observed: 0 };
  for (const { provider, model, payload } of records) {
    const { task, turnKey, tools, outcomes, delegated, trajectory, usage, stopReason, source = "pi" } = JSON.parse(payload);
    if (stopReason === "error" || stopReason === "aborted" || !task) continue;
    const total = sources.get(source) ?? { source, responses: 0, calls: 0, multi: 0, output: 0 };
    total.responses++;
    total.calls += tools?.length ?? 0;
    total.output += usage?.output ?? 0;
    if (tools?.length > 1) total.multi++;
    sources.set(source,total);
    if (trajectory) delegation.observed++;
    if (delegated) {
      delegation.responses++;
      delegation.output += usage?.output ?? 0;
      delegation.calls += outcomes?.length ?? 0;
      delegation.errors += outcomes?.filter(o => o.failed).length ?? 0;
    }
    for (const { kind, failed, afterError } of outcomes ?? []) {
      const key = source + ":" + kind;
      const stats = failures.get(key) ?? { source, kind, calls: 0, errors: 0,
        afterFailure: 0, failedAgain: 0, afterSuccess: 0, failedNext: 0 };
      stats.calls++;
      if (failed) stats.errors++;
      if (afterError === true) {
        stats.afterFailure++;
        if (failed) stats.failedAgain++;
      } else if (afterError === false) {
        stats.afterSuccess++;
        if (failed) stats.failedNext++;
      }
      failures.set(key,stats);
    }
    const kind = tools?.[0];
    if (!Object.hasOwn(hints,kind) || !tools.every(k => k === kind) || tools.length > 12 ||
        !model || model === "unknown" || !(usage?.output > 0)) continue;
    const key = JSON.stringify([source,provider,model,task,kind]);
    const g = groups.get(key) ?? { source, provider, model, task, kind, single: [], batch: [], turns: new Map() };
    const mode = tools.length === 1 ? "single" : "batch";
    const rate = usage.output / tools.length;
    g[mode].push(rate);
    if (turnKey) {
      const pair = g.turns.get(turnKey) ?? { single: [], batch: [] };
      pair[mode].push(rate);
      g.turns.set(turnKey,pair);
    }
    groups.set(key,g);
  }
  const evidence = [];
  for (const group of groups.values()) {
    const { single, batch, turns, ...key } = group;
    if (single.length < 10 || batch.length < 10) continue;
    const alone = median(single), together = median(batch);
    const pairs = [];
    for (const pair of turns.values()) {
      if (!pair.single.length || !pair.batch.length) continue;
      pairs.push(100 * (1 - median(pair.batch) / median(pair.single)));
    }
    const wins = pairs.filter(v => v > 0).length;
    evidence.push({ ...key, pairs: pairs.length, wins, pairedDifference: pairs.length ? median(pairs) : null, singles: single.length, batches: batch.length, alone, together,
      difference: Math.round(100 * (alone - together) / alone) });
  }
  evidence.sort((a,b) => Math.min(b.singles,b.batches) - Math.min(a.singles,a.batches));
  return { sources: [...sources.values()], evidence, delegation,
    failures: [...failures.values()].sort((a,b) => b.errors - a.errors || b.calls - a.calls) };
}

export function lessonFor(report,task) {
  const comparisons = report.evidence.filter(row => row.task === task && row.pairs >= 10);
  const qualifies = row => row.wins >= 0.8 * row.pairs && row.pairedDifference >= 15;
  for (const row of comparisons) {
    if (!qualifies(row)) continue;
    const peers = comparisons.filter(other => other.kind === row.kind);
    const supporting = peers.filter(qualifies);
    if (supporting.length * 2 <= peers.length) continue;
    return { kind: row.kind, hint: hints[row.kind], groups: supporting.length, compared: peers.length,
      sources: [...new Set(supporting.map(r => r.source))] };
  }
}

// Match only predefined failure classes. Keep no command, path or error text.
export function recovery(previous, event, kind, failures) {
  if (!event.isError || !["shell","read","search","edit"].includes(kind)) return;
  const text = event.result?.content?.find(p => typeof p?.text === "string")?.text?.slice(0,2000) ?? "";
  const issue = /command not found|: [^\n:]+: not found\b/i.test(text) ? "command"
    : /\bENOENT\b|no such file or directory/i.test(text) ? "path"
    : /\bETIMEDOUT\b|timed out|timeout exceeded/i.test(text) ? "timeout" : undefined;
  if (!issue) return;
  const next = { kind, issue };
  if (previous?.kind !== kind || previous.issue !== issue) return next;
  if (previous.shown) return { ...next, shown: true };
  const group = failures?.find(f => f.source === "pi" && f.kind === kind);
  if (!group || group.afterFailure < 30 || group.afterSuccess < 30 ||
      group.failedAgain / group.afterFailure - group.failedNext / group.afterSuccess < 0.05) return next;
  const hint = {
    command: "Check the executable and environment before another attempt.",
    path: "Check the working directory and exact path before another attempt.",
    timeout: "Check whether the operation is still running before another attempt.",
  }[issue];
  return { ...next, shown: true, hint: hint + " Two matching errors. Historical " + kind +
    " errors on the next call: " + group.failedAgain + "/" + group.afterFailure +
    " after error vs " + group.failedNext + "/" + group.afterSuccess + " after success." };
}
