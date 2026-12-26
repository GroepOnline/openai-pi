export function windowSize(seconds) {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds <= 0) return undefined;
  if (seconds % 86400 === 0) return seconds / 86400 + "d";
  if (seconds % 3600 === 0) return seconds / 3600 + "h";
  return Math.round(seconds / 60) + "m";
}

export function resetLabel(seconds) {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds <= 0) return undefined;
  const days = Math.floor(seconds / 86400), hours = Math.floor(seconds % 86400 / 3600), minutes = Math.floor(seconds % 3600 / 60);
  if (days) return "resets in " + days + "d" + (hours ? " " + hours + "h" : "");
  if (hours) return "resets in " + hours + "h" + (minutes ? " " + minutes + "m" : "");
  return "resets in " + (minutes > 0 ? minutes + "m" : "<1m");
}
