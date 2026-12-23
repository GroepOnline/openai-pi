import { createPerformanceReport } from "./performance.js";

export const graph = {
  baseline: { measured: "watch" },
  watch: { duplicate: "trial" },
  trial: { keep: "monitor", regress: "rollback" },
  monitor: { keep: "monitor", regress: "rollback" },
  rollback: {},
};

function regression(before, after) {
  const cache = row => row.usage.cachedPromptFraction;
  if (cache(before) !== null && cache(after) !== null && cache(before) - cache(after) > 0.15)
    return "cache reuse fell by over 15 percentage points";
  if (before.firstTextSamples >= 3 && after.firstTextSamples >= 3 &&
      after.meanFirstTextMs > before.meanFirstTextMs * 1.5 + 500)
    return "first text became slower";
  if (before.outputTokensPerSecond > 0 && after.outputTokensPerSecond !== null &&
      after.usage.output > 0 && before.usage.output > 0 &&
      after.outputTokensPerSecond < before.outputTokensPerSecond * 0.65)
    return "output rate fell by over 35%";
}

// Each transition consumes a real observation. No polling, generated prompts or retries.
export function createLoop(provider, model, prior) {
  // After a regression, try only large repeats on the next explicit start.
  const minimum = prior?.state === "rollback" ? 4096 : 1024;
  let byTool = {};
  let state = "baseline";
  let baseline, last;
  let report = createPerformanceReport();
  let count = 0, characters = 0;
  const move = event => { state = graph[state][event]; };
  const matches = (id, name) => provider === id && model === name;

  function record(sample, { characters: removed, byTool: omitted }) {
    if (!matches(sample.provider, sample.model) || state === "rollback" ||
        sample.stopReason === "aborted" || sample.stopReason === "error") return;
    if (state !== "baseline" && !removed) return;
    report.record(sample);
    const row = report.snapshot()[0];
    if (!row || row.usage.requests === count) return;
    if (state === "watch") move("duplicate");
    count++;
    characters += removed;
    for (const [name, size] of Object.entries(omitted)) byTool[name] = (byTool[name] ?? 0) + size;
    if (count < 3) return;
    if (state === "baseline") {
      baseline = row;
      move("measured");
    } else {
      const reason = regression(baseline, row);
      move(reason ? "regress" : "keep");
      last = { state, baseline, measured: row, minimum, characters, byTool, reason: reason ?? "no regression threshold crossed" };
    }
    report = createPerformanceReport();
    byTool = {};
    count = characters = 0;
    return last;
  }

  return {
    matches, record,
    status: () => ({ provider, model, state, minimum, count, characters, byTool, baseline, last }),
  };
}
