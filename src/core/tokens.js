/** Local session observations, not a second telemetry exporter or billing ledger. */

const tokenKeys = ["input", "output", "cacheRead", "cacheWrite", "reasoning"];
export const emptyUsage = () => ({ requests: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, observed: Object.fromEntries(tokenKeys.map(key => [key, 0])) });

export function addUsage(total, usage) {
  if (!usage || typeof usage !== "object" || !tokenKeys.some(key => usage[key] !== undefined)) return false;
  const next = {};
  for (const key of tokenKeys) {
    const value = usage[key] === undefined ? 0 : usage[key];
    if (!Number.isSafeInteger(value) || value < 0 || !Number.isSafeInteger(total[key] + value)) return false;
    next[key] = total[key] + value;
  }
  if (!Number.isSafeInteger(next.input + next.cacheRead + next.cacheWrite) || !Number.isSafeInteger(total.requests + 1)) return false;
  Object.assign(total, next, { requests: total.requests + 1 });
  for (const key of tokenKeys) if (usage[key] !== undefined) total.observed[key]++;
  return true;
}

export function addMessageUsage(total, message) {
  const usage = message?.usage;
  if (!usage || typeof usage !== "object") return false;
  const abortedPlaceholder = message.stopReason === "aborted" && tokenKeys.every(key => (usage[key] ?? 0) === 0);
  if (!abortedPlaceholder) return addUsage(total, usage);
  if (!Number.isSafeInteger(total.requests + 1)) return false;
  total.requests++;
  return true;
}

export function usageSummary(t) {
  const complete = key => t.observed[key] === t.requests && t.requests > 0;
  const prompt = ["input", "cacheRead", "cacheWrite"].every(complete) ? t.input + t.cacheRead + t.cacheWrite : null;
  const counters = Object.fromEntries(tokenKeys.map(key => [key, complete(key) ? t[key] : null]));
  return t.requests ? { requests: t.requests, ...counters, prompt, cachedPromptFraction: prompt ? t.cacheRead / prompt : null } : null;
}

export function sessionUsageSnapshot(ids, tokens, quotas, metadata) {
  return {
    schemaVersion: 1,
    source: "openai-pi",
    scope: "current-session",
    accounting: "local-observation-not-billing",
    accounts: [...ids].map(provider => {
      const t = tokens.get(provider) ?? emptyUsage();
      const meta = metadata?.get?.(provider);
      return {
        provider,
        ...(meta ? {
          ...(meta.name ? { name: meta.name } : {}),
          ...(meta.email ? { email: meta.email } : {}),
          ...(meta.plan ? { plan: meta.plan } : {}),
          ...(typeof meta.hidden === "boolean" ? { hidden: meta.hidden } : {}),
        } : {}),
        usage: usageSummary(t),
        quota: quotas.get(provider) ?? null,
      };
    }),
  };
}
