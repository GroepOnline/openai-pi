import { recommendations } from "../../../core/workload.js";

const n = value => value == null ? "—" : value >= 1000 ? (value / 1000).toFixed(1) + "k" : String(value);
const duration = value => value == null ? "—" : (value / 1000).toFixed(2) + "s";
const percent = value => value == null ? "—" : Math.round(100 * value) + "%";
const usd = value => value > 0 ? "$" + value.toFixed(3) : "—";
const meter = ratio => {
  const fill = Math.max(0, Math.min(12, Math.round(12 * ratio)));
  return "▰".repeat(fill) + "▱".repeat(12 - fill);
};

export function dashboard(state, ctx, row) {
  const used = ctx.getContextUsage?.();
  const size = used?.contextWindow ?? ctx.model?.contextWindow;
  const ratio = used?.tokens != null && size ? used.tokens / size : null;
  const cache = row?.usage.cachedPromptFraction;
  return [
    "Flow · " + state.mode + (state.mode === "auto" ? " → " + state.profile : "") +
      " · " + state.task + " · " + (ctx.model?.id ?? "no model"),
    "Context " + (ratio === null ? "—" : meter(ratio) + " " + percent(ratio)) +
      "   Cache " + percent(cache) + "   " + n(row?.usage.requests ?? 0) + " requests",
    "First text " + duration(row?.meanFirstTextMs) + "   " +
      (row?.outputTokensPerSecond?.toFixed(1) ?? "—") + " tok/s   Session " + usd(state.cost),
    "Tools " + n(state.context?.retained) + " chars   Omitted across requests " + n(state.omitted) + " chars   " +
      state.hidden + " declarations deferred",
  ];
}

export function toolsView(state) {
  const stats = [...state.tools].sort((a,b) => b[1].characters - a[1].characters);
  const total = stats.reduce((sum,[,s]) => sum + s.characters,0);
  return [
    "Tool activity · " + stats.length + " tools · " + n(total) + " characters",
    ...stats.map(([name,s]) => meter(s.characters / (total || 1)) + " " + name + " · " + s.calls +
      " calls · " + n(s.characters) + " chars · " + duration(s.ms) + " · " + s.errors + " failed"),
    "Bash limit · " + (state.mode === "off" ? "off" : state.policy?.limit ?? "pending") + " · routing " + state.goal,
    "Current request · " + state.hidden + " hidden declarations · " + n(state.schemaChars) + " schema characters omitted",
    "Context · " + (state.context?.compacted ?? 0) + " results shortened · " +
      (state.context?.largest ?? []).map(([name,size]) => name + " " + n(size)).join(" · "),
  ].join("\n");
}

export function compareView(rows, title, showProvider = false) {
  const best = recommendations(rows);
  const label = r => (showProvider ? r.provider + "/" : "") + r.model + " · " + r.profile;
  return [title, ...rows.slice(0,12).map(r =>
    label(r) + "  ×" + r.requests + " (" + r.timed + " timed)\n  median " + duration(r.medianMs) + "  p95 " + duration(r.p95Ms) +
    "  first " + duration(r.firstTextMs) + "  " + (r.outputPerSecond ?? "—") + " tok/s" +
    "\n  cache " + (r.cachePercent == null ? "—" : r.cachePercent + "%") + "  uncached/request " +
    n(r.meanUncached) + "  cost/request " + usd(r.costUSD / r.requests)),
    ...Object.entries(best).filter(([,r]) => r).map(([key,r]) => key + " → " + label(r)),
    rows.length ? "Cost can be a catalog estimate. Workloads vary." : "No observations yet. Use /provider-data scan.",
  ].join("\n");
}
