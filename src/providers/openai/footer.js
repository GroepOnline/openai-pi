import { resetLabel } from "../../core/windows.js";

/** Compact form for a Pi footer status. Plain text: Wishcraft renders extension statuses verbatim. */
export function footerText(windows, { now = Date.now() } = {}) {
  const parts = ["primary", "secondary"].flatMap(name => {
    const window = windows?.[name];
    if (!window || typeof window.percent !== "number") return [];
    // shortcut: Codex windows are the 5h primary and 7d secondary ones; a live
    // reading replaces these labels with the sizes the API itself reports.
    return [(window.size ?? (name === "primary" ? "5h" : "7d")) + " " + window.percent + "%"];
  });
  const limited = Boolean(windows?.limitReached)
    || windows?.primary?.percent >= 100
    || windows?.secondary?.percent >= 100;
  if (limited) {
    const type = windows?.limitReachedType;
    const resetTarget = (type && windows?.[type]?.resetAt)
      ?? (windows?.primary?.percent >= 100 ? windows.primary.resetAt : undefined)
      ?? (windows?.secondary?.percent >= 100 ? windows.secondary.resetAt : undefined)
      ?? windows?.primary?.resetAt
      ?? windows?.secondary?.resetAt;
    const reset = resetTarget ? resetLabel(resetTarget - now / 1000) : undefined;
    parts.push(reset ? "LIMIT " + reset : "LIMIT");
  }
  return parts.join(" · ");
}
