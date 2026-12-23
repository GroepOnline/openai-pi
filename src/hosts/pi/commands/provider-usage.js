import { insights } from "../../../core/insights.js";

function formatInsight({ provider, model, kind, evidence, suggestion }) {
  const numbers = Object.entries(evidence).map(([key, value]) => key + "=" + value).join(", ");
  return `${provider}/${model ?? "?"} · ${kind} (${numbers})\n${suggestion}`;
}

function format(row) {
  const ms = n => n === null ? "?" : Math.round(n) + " ms";
  const cache = row.usage.cachedPromptFraction;
  const speed = row.outputTokensPerSecond;
  return [
    row.provider + "/" + (row.model ?? "?"),
    row.usage.requests + " requests",
    "cached " + (cache === null ? "?" : Math.round(cache * 100) + "%"),
    "headers " + ms(row.meanHeadersMs),
    "first text " + ms(row.meanFirstTextMs),
    "total " + ms(row.meanDurationMs),
    (speed === null ? "?" : speed.toFixed(1)) + " output tok/s",
  ].join(" · ");
}

export function registerProviderUsage(pi, snapshot) {
  pi.registerCommand("provider-insights", {
    description: "Find token and latency optimization opportunities in this session",
    handler(args, ctx) {
      const mode = args.trim();
      if (mode && mode !== "json") return ctx.ui.notify("Use /provider-insights [json].", "warning");
      const rows = snapshot();
      const findings = insights(rows);
      const text = mode === "json"
        ? JSON.stringify({ schemaVersion: 1, scope: "current-session", findings }, null, 2)
        : findings.map(formatInsight).join("\n\n") || (rows.some(row => row.usage.requests >= 3)
          ? "No thresholds crossed in the available measurements."
          : "Collect at least three responses from the same provider and model.");
      ctx.ui.notify(text, "info");
    },
  });
  pi.registerCommand("provider-usage", {
    description: "Local cache, latency and throughput by provider and model",
    handler(args, ctx) {
      const mode = args.trim();
      if (mode && mode !== "json") return ctx.ui.notify("Use /provider-usage [json].", "warning");
      const models = snapshot();
      const text = mode === "json"
        ? JSON.stringify({ schemaVersion: 1, scope: "current-session", models }, null, 2)
        : models.map(format).join("\n") || "No provider usage reported this session.";
      ctx.ui.notify(text, "info");
    },
  });
}
