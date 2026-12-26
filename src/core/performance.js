import { emptyUsage, addMessageUsage, usageSummary } from "./tokens.js";

// One accumulator per provider/model. Never retain message bodies or individual samples.
export function createPerformanceReport() {
  const rows = new Map();

  function record({ provider, model, usage, stopReason, durationMs, headersMs, firstTextMs }) {
    if (typeof provider !== "string" || !provider.trim()) return;
    model = typeof model === "string" && model ? model : null;
    const key = JSON.stringify([provider, model]);
    const row = rows.get(key) ?? {
      provider, model, tokens: emptyUsage(), headers: 0, responses: 0, elapsed: 0, timed: 0,
      firstText: 0, textElapsed: 0, streamed: 0, output: 0, outputMs: 0,
    };
    if (!addMessageUsage(row.tokens, { usage, stopReason })) return;
    rows.set(key, row);
    if (stopReason === "aborted" || stopReason === "error" || !Number.isFinite(durationMs) || durationMs <= 0) return;
    if (Number.isFinite(headersMs) && headersMs >= 0 && headersMs <= durationMs) {
      row.responses++;
      row.headers += headersMs;
    }
    row.timed++;
    row.elapsed += durationMs;
    if (Number.isFinite(firstTextMs) && firstTextMs >= 0 && firstTextMs <= durationMs) {
      row.streamed++;
      row.firstText += firstTextMs;
      row.textElapsed += durationMs;
    }
    if (usage.output !== undefined) {
      row.output += usage.output;
      row.outputMs += durationMs;
    }
  }

  function snapshot() {
    return [...rows.values()].map(row => ({
      provider: row.provider, model: row.model, usage: usageSummary(row.tokens),
      timedRequests: row.timed, firstTextSamples: row.streamed,
      headerSamples: row.responses,
      meanHeadersMs: row.responses ? row.headers / row.responses : null,
      meanDurationMs: row.timed ? row.elapsed / row.timed : null,
      firstTextTimeFraction: row.streamed ? row.firstText / row.textElapsed : null,
      meanFirstTextMs: row.streamed ? row.firstText / row.streamed : null,
      outputTokensPerSecond: row.outputMs ? 1000 * row.output / row.outputMs : null,
    }));
  }
  return { record, snapshot };
}
