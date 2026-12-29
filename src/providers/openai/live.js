import { identity } from "./identity.js";
import { windowSize, resetLabel } from "../../core/windows.js";

/** Live subscription windows for one signed-in Codex account. Network read, never a prompt. */
export async function liveQuota(token, request = fetch) {
  const account = identity(token)?.account;
  if (typeof account !== "string" || !account) throw new Error("Missing Codex account");
  const res = await request("https://chatgpt.com/backend-api/wham/usage", {
    redirect: "error", signal: AbortSignal.timeout(8000),
    headers: { Authorization: "Bearer " + token, "ChatGPT-Account-Id": account }
  });
  if (!res.ok) throw new Error("Quota unavailable (HTTP " + res.status + ")");
  const body = await res.json();
  const limit = body?.rate_limit;
  const windows = {};
  const lines = ["primary", "secondary"].flatMap(name => {
    const window = limit?.[name + "_window"];
    const percent = window?.used_percent;
    if (!Number.isFinite(percent) || percent < 0 || percent > 100) return [];
    const size = windowSize(window.limit_window_seconds);
    const resetAfter = window.reset_after_seconds ?? (window.reset_at && window.reset_at - Date.now() / 1000);
    const reset = resetLabel(resetAfter);
    const resetAt = typeof window.reset_at === "number" ? window.reset_at
      : typeof window.reset_after_seconds === "number" ? Math.round(Date.now() / 1000 + window.reset_after_seconds) : undefined;
    windows[name] = { percent, size, durationSeconds: window.limit_window_seconds, ...(Number.isSafeInteger(resetAt) && resetAt > 0 ? { resetAt } : {}) };
    return [[name + ": " + percent + "% used", size && "of " + size, reset].filter(Boolean).join(", ")];
  });
  if (limit?.limit_reached) {
    windows.limitReached = true;
    if (body?.rate_limit_reached_type) windows.limitReachedType = body.rate_limit_reached_type;
    lines.unshift("limit reached" + (body?.rate_limit_reached_type ? ": " + body.rate_limit_reached_type : ""));
  }
  return { lines, windows, limitReached: Boolean(limit?.limit_reached), limitReachedType: body?.rate_limit_reached_type };
}
