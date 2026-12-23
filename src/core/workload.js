// The classifier runs locally once per user turn. Only the category is retained.
export function workload(prompt = "", previous = "general") {
  const text = prompt.trim().toLowerCase();
  if (/^(ja|ok[eé]?|yes|sure|doe maar|ga (maar )?(verder|door)|doorpakken|continue|go ahead|proceed|next|verder|go on)[.! ,]*$/.test(text)) return previous;
  if (/\b(architectuur|architecture|ontwerp|design|migrat\w*|investigat\w*|onderzoek|debug\w*|race condition|root cause|complex|analyseer|audit|diagnos\w*)\b/.test(text)) return "analysis";
  if (/\b(implement\w*|bouw\w*|build|create|maak|refactor\w*|fix\w*|repareer|wijzig\w*|verander|update|upgrade|add|schrijf|write|ontwikkel\w*)\b/.test(text)) return "build";
  if (/\b(summar\w*|samenvat\w*|vat samen|status|list|toon|zoek\w*|find|locate|waar|show|vert(aal|alen)|translate|format|benoem|which|welke)\b/.test(text) && text.length < 500) return "lookup";
  return "general";
}

export const profiles = {
  off: { limit: Infinity, note: "" },
  lean: {
    limit: 12000, thinking: "low",
    note: "Answer concisely. Search before reading; request only needed ranges. Do not repeat unchanged output. Preserve task requirements.",
  },
  build: {
    limit: 36000, thinking: "medium",
    note: "Use focused excerpts and small edits. Reuse earlier results and report changes and verification concisely.",
  },
  deep: {
    limit: 90000, thinking: "high",
    note: "Preserve evidence for unresolved decisions. Compare alternatives where useful. Use targeted excerpts for large files and logs.",
  },
};

export const autoGuideline = "Adapt depth to the task: answer lookups concisely with focused excerpts, implement with small edits and brief verification, and preserve evidence and compare alternatives for analysis. Search before reading; request only needed ranges; reuse earlier results; do not repeat unchanged output; preserve task requirements.";

export function guidelineFor(mode, profile) {
  return mode === "auto" ? autoGuideline : profiles[profile]?.note ?? "";
}

export function chooseProfile(mode, task, pressure) {
  if (mode !== "auto") return mode;
  if (task === "analysis") return "deep";
  if (task === "lookup" || (pressure >= 0.8 && task === "general")) return "lean";
  return "build";
}

// Compare completed observations from similar workloads. All recommendations
// use reported costs, which can include catalog estimates.
export function compareRuns(samples, { provider, task } = {}) {
  const groups = new Map();
  for (const sample of samples) {
    if ((provider && sample.provider !== provider) || (task && sample.task !== task)) continue;
    if (!sample.model || ["error", "aborted"].includes(sample.stopReason)) continue;
    const key = JSON.stringify([sample.provider, sample.model, sample.profile ?? "off"]);
    let group = groups.get(key);
    if (!group) {
      group = { provider: sample.provider, model: sample.model, profile: sample.profile ?? "off",
        requests: 0, prompt: 0, cached: 0, complete: 0, output: 0, ms: 0, elapsed: [], first: [],
        cost: 0, priced: 0, omitted: 0 };
      groups.set(key, group);
    }
    group.requests++;
    const { input, output, cacheRead, cacheWrite } = sample.usage ?? {};
    if ([input, cacheRead, cacheWrite].every(Number.isFinite)) {
      group.prompt += input + cacheRead + cacheWrite;
      group.cached += cacheRead;
      group.complete++;
    }
    if (sample.durationMs > 0) {
      group.elapsed.push(sample.durationMs);
      if (Number.isFinite(output)) {
        group.ms += sample.durationMs;
        group.output += output;
      }
    }
    if (Number.isFinite(sample.firstTextMs)) group.first.push(sample.firstTextMs);
    if (Number.isFinite(sample.costUSD)) {
      group.priced++;
      group.cost += sample.costUSD;
    }
    group.omitted += sample.omitted ?? 0;
  }
  const percentile = (values, fraction) => values.length
    ? Math.round(values.sort((a,b) => a - b)[Math.ceil(values.length * fraction) - 1]) : null;
  return [...groups.values()].map(g => ({
    provider: g.provider, model: g.model, profile: g.profile, requests: g.requests,
    timed: g.elapsed.length, complete: g.complete,
    medianMs: percentile(g.elapsed, 0.5), p95Ms: percentile(g.elapsed, 0.95),
    firstTextMs: percentile(g.first, 0.5),
    outputPerSecond: g.ms ? Math.round(10000 * g.output / g.ms) / 10 : null,
    cachePercent: g.prompt ? Math.round(100 * g.cached / g.prompt) : null,
    meanUncached: g.complete ? Math.round((g.prompt - g.cached) / g.complete) : null,
    costUSD: g.priced === g.requests ? g.cost : null,
    omitted: g.omitted,
  })).sort((a, b) => b.requests - a.requests);
}

export function recommendations(rows) {
  const comparable = rows.filter(row => row.requests >= 3);
  const best = score => comparable.filter(r => Number.isFinite(score(r))).sort((a,b) => score(a) - score(b))[0];
  return {
    fastest: best(row => row.timed >= 3 ? row.medianMs : null),
    throughput: best(row => row.timed >= 3 && row.outputPerSecond > 0 ? -row.outputPerSecond : null),
    economical: best(row => row.costUSD > 0 ? row.costUSD / row.requests : null),
    leastInput: best(row => row.complete >= 3 ? row.meanUncached : null),
  };
}
