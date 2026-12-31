import { windowSize, resetLabel } from "../../core/windows.js";

// Precompiled: the header path runs on every response, so it must not build a
// RegExp per call.
const INT_1_6 = /^\d{1,6}$/, INT_1_12 = /^\d{1,12}$/, INT_1_16 = /^\d{1,16}$/, PCT = /^\d+(?:\.\d+)?$/;
const isInt = (raw, pattern) => typeof raw === "string" && pattern.test(raw) && Number.isSafeInteger(Number(raw));

export function headerGetter(headers) {
  if (!headers || typeof headers !== "object") return undefined;
  return typeof headers.get === "function" ? name => headers.get(name) ?? undefined : name => headers[name];
}

export function quotaObservation(headers, { subscriptionOnly = false, source = "response-headers", observedAt = new Date().toISOString() } = {}) {
  const get = headerGetter(headers);
  if (!get) return null;
  const values = [];
  for (const window of ["primary", "secondary"]) {
    const raw = get("x-codex-" + window + "-used-percent");
    if (typeof raw === "string" && PCT.test(raw) && Number(raw) <= 100) {
      values.push({ dimension: "subscription-used", window, unit: "percent", value: Number(raw) });
    }
    const minutes = get("x-codex-" + window + "-window-minutes");
    if (isInt(minutes, INT_1_6) && Number(minutes) > 0) {
      values.push({ dimension: "subscription-window", window, unit: "minutes", value: Number(minutes) });
    }
    const resetsAt = get("x-codex-" + window + "-reset-at");
    if (isInt(resetsAt, INT_1_12) && Number(resetsAt) > 0) {
      values.push({ dimension: "subscription-resets-at", window, unit: "unix-seconds", value: Number(resetsAt) });
    }
  }
  if (!subscriptionOnly) for (const dimension of ["requests", "tokens"]) {
    const raw = get("x-ratelimit-remaining-" + dimension);
    if (isInt(raw, INT_1_16)) values.push({ dimension: "rate-limit-remaining", unit: dimension, value: Number(raw) });
  }
  const reached = get("x-codex-rate-limit-reached-type");
  if (typeof reached === "string" && reached) {
    values.push({ dimension: "subscription-limit-reached", unit: "boolean", value: true, window: reached });
  }
  // Credits are only ever reported on the wire, never by the subscription endpoint.
  const balance = get("x-codex-credits-balance");
  if (isInt(balance, INT_1_16)) values.push({ dimension: "credits-remaining", unit: "credits", value: Number(balance) });
  else if (get("x-codex-credits-unlimited") === "true") values.push({ dimension: "credits-unlimited", unit: "boolean", value: true });
  else if (get("x-codex-credits-has-credits") === "false") values.push({ dimension: "credits-remaining", unit: "credits", value: 0 });
  return values.length ? { source, observedAt, values } : null;
}

export function liveUsageObservation(reading, { observedAt = new Date().toISOString() } = {}) {
  const values = [];
  for (const window of ["primary", "secondary"]) {
    const percent = reading?.windows?.[window]?.percent;
    if (typeof percent === "number" && percent >= 0 && percent <= 100) {
      const data = reading.windows[window];
      values.push({ dimension: "subscription-used", window, unit: "percent", value: percent });
      if (Number.isFinite(data.durationSeconds) && data.durationSeconds > 0) {
        values.push({ dimension: "subscription-window", window, unit: "minutes", value: data.durationSeconds / 60 });
      }
      if (Number.isSafeInteger(data.resetAt) && data.resetAt > 0) {
        values.push({ dimension: "subscription-resets-at", window, unit: "unix-seconds", value: data.resetAt });
      }
    }
  }
  if (reading?.limitReached) {
    values.push({ dimension: "subscription-limit-reached", unit: "boolean", value: true, ...(reading.limitReachedType ? { window: reading.limitReachedType } : {}) });
  }
  return values.length ? { source: "live-subscription", observedAt, values } : null;
}

/** Extract compact footer windows from an already-parsed quotaObservation (avoids double-parsing headers). */
export function observationWindows(observation) {
  if (!observation?.values?.length) return {};
  const windows = {};
  const sizes = {};
  const resets = {};
  let limitReached = false;
  let limitReachedType;
  for (const v of observation.values) {
    if (v.dimension === "subscription-used" && (v.window === "primary" || v.window === "secondary")) {
      windows[v.window] = { percent: v.value, size: undefined };
    } else if (v.dimension === "subscription-window" && (v.window === "primary" || v.window === "secondary")) {
      sizes[v.window] = windowSize(v.value * 60);
    } else if (v.dimension === "subscription-resets-at" && (v.window === "primary" || v.window === "secondary")) {
      resets[v.window] = v.value;
    } else if (v.dimension === "subscription-limit-reached" && v.value === true) {
      limitReached = true;
      if (v.window) limitReachedType = v.window;
    }
  }
  for (const name of ["primary", "secondary"]) {
    if (windows[name]) {
      if (sizes[name]) windows[name].size = sizes[name];
      if (resets[name]) windows[name].resetAt = resets[name];
    }
  }
  if (limitReached) {
    windows.limitReached = true;
    if (limitReachedType) windows.limitReachedType = limitReachedType;
  }
  return windows;
}

/** Rank accounts by available subscription headroom (non-limited first, then lowest max-window usage). */
export function rankAccountsByHeadroom(ids, observations) {
  const scored = [];
  for (const id of ids) {
    const obs = observations?.get?.(id);
    if (!obs?.values?.length) continue;
    let primary = null, secondary = null, limited = false;
    for (const v of obs.values) {
      if (v.dimension === "subscription-used") {
        if (v.window === "primary") primary = v.value;
        else if (v.window === "secondary") secondary = v.value;
      } else if (v.dimension === "subscription-limit-reached" && v.value === true) {
        limited = true;
      }
    }
    if (primary === null && secondary === null && !limited) continue;
    if ((primary !== null && primary >= 100) || (secondary !== null && secondary >= 100)) limited = true;
    const maxUsed = Math.max(primary ?? 0, secondary ?? 0);
    scored.push({ id, limited, primary, secondary, maxUsed });
  }
  scored.sort((a, b) => {
    if (a.limited !== b.limited) return a.limited ? 1 : -1;
    if (a.maxUsed !== b.maxUsed) return a.maxUsed - b.maxUsed;
    return (a.primary ?? 0) - (b.primary ?? 0);
  });
  return scored;
}

export function describeQuota(observation, { now = Date.now() } = {}) {
  return observation?.values.flatMap(value => {
    switch (value.dimension) {
      case "subscription-used": return [value.window + ": " + value.value + "% used"];
      case "subscription-window": return [];
      case "subscription-resets-at": {
        const reset = resetLabel(value.value - now / 1000);
        return reset ? [value.window + " " + reset] : [];
      }
      case "subscription-limit-reached": return [value.window ? "limit reached: " + value.window : "limit reached"];
      case "credits-remaining": return ["credits left: " + value.value];
      case "credits-unlimited": return ["credits unlimited"];
      default: return [value.unit + " remaining: " + value.value];
    }
  }) ?? [];
}

// The app-server itself reads these names off every response (x-codex-<window>-…),
// so the footer can carry real window sizes without a network read.
function headerWindowSize(get, name) {
  const raw = get("x-codex-" + name + "-window-minutes");
  if (typeof raw !== "string" || !/^\d{1,6}$/.test(raw)) return undefined;
  const minutes = Number(raw);
  return minutes > 0 ? windowSize(minutes * 60) : undefined;
}

/** Percentages and window sizes from the response headers of a request that already ran. */
export function headerWindows(headers) {
  const get = headerGetter(headers);
  if (!get) return {};
  const windows = {};
  for (const name of ["primary", "secondary"]) {
    const raw = get("x-codex-" + name + "-used-percent");
    if (typeof raw !== "string" || !/^\d+(\.\d+)?$/.test(raw) || Number(raw) > 100) continue;
    windows[name] = { percent: Number(raw), size: headerWindowSize(get, name) };
  }
  return windows;
}
