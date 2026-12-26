import { createPerformanceReport } from "../../core/performance.js";
import { insights } from "../../core/insights.js";

export const types = ["session.step.started", "session.text.delta", "session.step.ended", "session.deleted"];

// Keep state separate for interleaved sessions. Only step.ended is billable input to
// the counters; usage.updated and usage.recorded may repeat the same observation.
export function createSessionReports() {
  const sessions = new Map();
  function record({ type, data, created }) {
    const { sessionID, assistantMessageID } = data;
    if (type === "session.deleted") {
      sessions.delete(sessionID);
      return;
    }
    if (type === "session.step.started") {
      const state = sessions.get(sessionID) ?? { report: createPerformanceReport(), pending: new Map() };
      sessions.set(sessionID, state);
      state.pending.set(assistantMessageID, {
        start: data.started, model: data.model.id, provider: data.model.providerID,
      });
      return;
    }
    const state = sessions.get(sessionID);
    const step = state?.pending.get(assistantMessageID);
    if (!step) return;
    if (type === "session.text.delta" && data.delta) step.firstTextMs ??= created - step.start;
    if (type !== "session.step.ended") return;
    state.pending.delete(assistantMessageID);
    const { input, output, reasoning, cache } = data.tokens;
    state.report.record({
      provider: step.provider, model: step.model, stopReason: data.finish,
      usage: { input, output, reasoning, cacheRead: cache.read, cacheWrite: cache.write },
      durationMs: created - step.start, firstTextMs: step.firstTextMs,
    });
  }
  function read(sessionID) {
    const models = sessions.get(sessionID)?.report.snapshot() ?? [];
    return { connected: !reports.disconnected, scope: "current-session", models, findings: insights(models) };
  }
  const reports = { record, read, disconnected: false };
  return reports;
}
