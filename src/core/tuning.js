import { compareRuns } from "./workload.js";

// Use a high percentile so most successful commands reach the model in full.
// The cap belongs to a result, not a request: later prompts reuse the same view.
export const resultRanges = {
  bash: { lean: [3000, 6000], build: [6000, 10000], deep: [12000, 20000] },
  codemode: { lean: [4000, 12000], build: [8000, 24000], deep: [16000, 48000] },
};
const profiles = ["lean", "build", "deep"];

export function toolSizes(samples, tool) {
  if (tool === "bash") return samples.flatMap(s => s.bashSizes ?? []).filter(n => n > 0);
  if (tool === "codemode") {
    return samples.flatMap(s => s.codemodeSizes ??
      (s.toolSizes?.codemode ? [s.toolSizes.codemode] : [])).filter(n => n > 0);
  }
  return [];
}

export function resultPolicy(sizes, profile, tool = "bash") {
  const [min, max] = resultRanges[tool]?.[profile] ?? [Infinity, Infinity];
  const sorted = sizes.filter(n => n > 0).sort((a, b) => a - b);
  const p90 = sorted[Math.ceil(sorted.length * 0.9) - 1];
  const limit = sorted.length >= 20 ? Math.max(min, Math.min(max, Math.ceil(p90 / 500) * 500)) : max;
  const large = sorted.filter(n => n > limit);
  return { limit, calls: sorted.length, p90, large: large.length,
    excess: large.reduce((sum, n) => sum + n - limit, 0) };
}

export function bashPolicy(samples, profile) {
  return resultPolicy(toolSizes(samples, "bash"), profile, "bash");
}

export function codemodePolicy(samples, profile) {
  return resultPolicy(toolSizes(samples, "codemode"), profile, "codemode");
}

export function toolLimits(samples) {
  return {
    limits: Object.fromEntries(profiles.map(profile => [profile, bashPolicy(samples, profile)])),
    codemodeLimits: Object.fromEntries(profiles.map(profile => [profile, codemodePolicy(samples, profile)])),
  };
}

// Resolve a provider/task policy from persisted snapshots. Exact recent history
// wins when it has enough tool calls, then exact archive history, then provider
// and global aggregates. Below 20 calls a bucket keeps the profile ceiling.
export function resolvePolicy(snapshots, provider, task) {
  const id = JSON.stringify([provider, task]);
  const live = snapshots?.live, archive = snapshots?.archive;
  const liveExact = live?.policies?.[id], archiveExact = archive?.policies?.[id];
  const liveProvider = provider == null ? undefined : live?.providers?.[provider];
  const archiveProvider = provider == null ? undefined : archive?.providers?.[provider];
  function pick(tool) {
    const field = tool === "bash" ? "limits" : "codemodeLimits";
    const candidates = [
      [liveExact, "recent"],
      [archiveExact, "archive"],
      [liveProvider, "recent provider aggregate"],
      [archiveProvider, "archive provider aggregate"],
      [live?.global, "recent aggregate"],
      [archive?.global, "archive aggregate"],
    ];
    for (const [source, origin] of candidates) {
      const limits = source?.[field];
      if ((limits?.lean?.calls ?? 0) >= 20) return { limits, origin };
    }
    return {
      limits: Object.fromEntries(profiles.map(profile => [profile, resultPolicy([], profile, tool)])),
      origin: "defaults",
    };
  }
  const bash = pick("bash"), codemode = pick("codemode");
  const exact = liveExact?.limits?.lean?.calls >= 20 ? liveExact : archiveExact ?? liveExact;
  return {
    count: exact?.count ?? 0,
    limits: bash.limits,
    origin: bash.origin,
    codemodeLimits: codemode.limits,
    codemodeOrigin: codemode.origin,
    origins: { bash: bash.origin, codemode: codemode.origin },
    comparisons: [...(liveExact?.comparisons ?? []), ...(archiveExact?.comparisons ?? [])],
    routes: [liveExact?.routes, archiveExact?.routes].filter(Boolean),
  };
}

// Compare the same provider and workload with enough observations for the
// chosen metric. Prefer the current model when the difference is small.
const metrics = {
    speed: row => row.medianMs,
    throughput: row => row.outputPerSecond > 0 ? 1 / row.outputPerSecond : null,
    cost: row => row.costUSD > 0 ? row.costUSD / row.requests : null,
    input: row => row.meanUncached,
};

export function routeRows(samples,goal) {
  const metric = metrics[goal];
  if (!metric) return [];
  const eligible = samples.filter(s => s.stopReason !== "error" && s.stopReason !== "aborted");
  const measured = eligible.filter(s => {
    if (goal === "cost") return s.costUSD > 0;
    if (goal === "input") return [s.usage?.input, s.usage?.cacheRead, s.usage?.cacheWrite].every(Number.isFinite);
    return s.durationMs > 0 && (goal !== "throughput" || s.usage?.output > 0);
  });
  return compareRuns(measured.map(s => ({ ...s, profile: "all" })))
    .filter(r => r.requests >= 5 && Number.isFinite(metric(r))).sort((a,b) => metric(a) - metric(b));
}

export function selectLearnedRoute(windows,available,current,goal) {
  const models = new Set(available.filter(m=>m.provider === current.provider).map(m => m.id));
  const metric = metrics[goal];
  if (!metric) return;
  for (const window of windows) {
    const rows = (window[goal] ?? []).filter(r => r.provider === current.provider && models.has(r.model));
    const result = select(rows,current,goal,metric);
    if (result) return result;
  }
}

function select(rows,current,goal,metric) {
  const baseline = rows.find(row => row.model === current.id);
  if (!baseline || rows.length < 2) return;
  const winner = rows[0];
  const gain = baseline === winner || !metric(baseline) ? 0 : 1 - metric(winner) / metric(baseline);
  return { goal, model: gain >= 0.15 ? winner.model : current.id, baseline, winner, gain };
}

export function selectRoute(samples,available,current,goal) {
  return selectLearnedRoute([{ [goal]:routeRows(samples,goal) }],available,current,goal);
}
