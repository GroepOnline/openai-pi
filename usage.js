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

export function quotaObservation(headers, { subscriptionOnly = false, source = "response-headers", observedAt = new Date().toISOString() } = {}) {
  const values = [];
  if (!headers || typeof headers !== "object") return null;
  for (const window of ["primary", "secondary"]) {
    const raw = headers["x-codex-" + window + "-used-percent"];
    if (typeof raw === "string" && /^\d+(\.\d+)?$/.test(raw) && Number(raw) <= 100) {
      values.push({ dimension: "subscription-used", window, unit: "percent", value: Number(raw) });
    }
  }
  if (!subscriptionOnly) for (const dimension of ["requests", "tokens"]) {
    const raw = headers["x-ratelimit-remaining-" + dimension];
    if (typeof raw === "string" && /^\d{1,16}$/.test(raw) && Number.isSafeInteger(Number(raw))) {
      values.push({ dimension: "rate-limit-remaining", unit: dimension, value: Number(raw) });
    }
  }
  return values.length ? { source, observedAt, values } : null;
}

export function liveUsageObservation(reading, { observedAt = new Date().toISOString() } = {}) {
  const values = [];
  for (const window of ["primary", "secondary"]) {
    const percent = reading?.windows?.[window]?.percent;
    if (typeof percent === "number" && percent >= 0 && percent <= 100) {
      values.push({ dimension: "subscription-used", window, unit: "percent", value: percent });
    }
  }
  if (reading?.limitReached) {
    values.push({ dimension: "subscription-limit-reached", unit: "boolean", value: true, ...(reading.limitReachedType ? { window: reading.limitReachedType } : {}) });
  }
  return values.length ? { source: "live-subscription", observedAt, values } : null;
}

export function describeQuota(observation) {
  return observation?.values.map(value => value.dimension === "subscription-used"
    ? value.window + ": " + value.value + "% used"
    : value.unit + " remaining: " + value.value) ?? [];
}

export function sessionUsageSnapshot(ids, tokens, quotas) {
  return {
    schemaVersion: 1,
    source: "openai-pi",
    scope: "current-session",
    accounting: "local-observation-not-billing",
    accounts: [...ids].map(provider => {
      const t = tokens.get(provider) ?? emptyUsage();
      const complete = key => t.observed[key] === t.requests && t.requests > 0;
      const prompt = ["input", "cacheRead", "cacheWrite"].every(complete) ? t.input + t.cacheRead + t.cacheWrite : null;
      const counters = Object.fromEntries(tokenKeys.map(key => [key, complete(key) ? t[key] : null]));
      return {
        provider,
        usage: t.requests ? { requests: t.requests, ...counters, prompt, cachedPromptFraction: prompt ? t.cacheRead / prompt : null } : null,
        quota: quotas.get(provider) ?? null,
      };
    }),
  };
}
