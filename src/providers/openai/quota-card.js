import { observationWindows } from "./quota.js";
import { resetLabel } from "../../core/windows.js";

function quotaRows(observation, now) {
  const windows = observationWindows(observation);
  const rows = ["primary", "secondary"].flatMap((key, index) => {
    const window = windows[key];
    if (!window) return [];
    const label = window.size || (index ? "Long" : "Short");
    const filled = Math.round(window.percent / 10);
    const bar = "█".repeat(filled) + "░".repeat(10 - filled);
    const left = Math.round((100 - window.percent) * 10) / 10;
    if (window.resetAt && window.resetAt * 1000 <= now)
      return [label.padEnd(5) + " reset passed · refresh"];
    const reset = window.resetAt && resetLabel(window.resetAt - now / 1000);
    return [label.padEnd(5) + " " + bar + "  " + left + "% left" + (reset ? " · " + reset : "")];
  });
  if (windows.limitReached) rows.unshift("Limit reached at last reading");
  for (const v of observation?.values ?? []) {
    if (v.dimension === "rate-limit-remaining" && ["tokens", "requests"].includes(v.unit))
      rows.push("API " + v.unit + " left: " + v.value.toLocaleString("en-US"));
    if (v.dimension === "credits-remaining") rows.push("Credits left: " + v.value.toLocaleString("en-US"));
    if (v.dimension === "credits-unlimited") rows.push("Credits: unlimited");
  }
  return rows;
}

export function quotaCard({ id, codex, plan, observation, usage }, now = Date.now()) {
  const slot = id.replace(/^openai(-codex)?-?/, "");
  const tier = typeof plan === "string" && /^[a-z0-9_-]{1,24}$/i.test(plan) ? " · " + plan : "";
  const title = (codex ? "OpenAI Codex" : "OpenAI API") + (slot ? " · " + slot : "") + tier;
  const measured = quotaRows(observation, now);
  const date = Date.parse(observation?.observedAt);
  const source = observation?.source === "live-subscription" ? "OpenAI subscription" : "OpenAI response headers";
  const ago = Number.isFinite(date) ? Math.max(0, Math.floor((now - date) / 60000)) : undefined;
  const lines = measured.length ? [
    ...measured, "Source: " + source + (ago === undefined ? "" : " · read " + (ago ? ago + "m ago" : "<1m ago"))
  ] : [codex ? "Subscription quota not reported yet" : "API rate limits not reported yet"];
  if (usage?.requests > 0) lines.push(
    "This Pi session: " + usage.requests + " requests · " + (usage.prompt?.toLocaleString("en-US") ?? "?") +
      " input · " + (usage.output?.toLocaleString("en-US") ?? "?") + " output" +
      (usage.reasoning == null ? "" : " (" + usage.reasoning.toLocaleString("en-US") + " reasoning)") +
      (usage.cachedPromptFraction == null ? "" : " · " + Math.round(100 * usage.cachedPromptFraction) + "% cached")
  );
  return { title, lines };
}

export function quotaFooter(observation, now = Date.now()) {
  const windows = observationWindows(observation);
  const parts = ["primary", "secondary"].flatMap((key, i) => {
    const w = windows[key];
    if (!w) return [];
    const value = w.resetAt && w.resetAt * 1000 <= now ? "refresh" : Math.floor(100 - w.percent) + "% left";
    return [(w.size || (i ? "Long" : "Short")) + " " + value];
  });
  if (windows.limitReached) parts.push("limit at last read");
  return parts.length ? "Codex · " + parts.join(" · ") : undefined;
}
