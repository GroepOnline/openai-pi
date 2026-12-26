import { randomBytes } from "node:crypto";

// Deliberate allowlist: custom provider IDs and model aliases can identify a client.
export function exportFields(result) {
  const fields = { decision: result.state, omittedCharacters: result.characters, minimum: result.minimum };
  for (const [prefix, row] of [["before", result.baseline], ["after", result.measured]]) {
    const metrics = {
      requests: row.usage.requests, prompt: row.usage.prompt, cacheRead: row.usage.cacheRead,
      cacheWrite: row.usage.cacheWrite, output: row.usage.output, reasoning: row.usage.reasoning,
      headersMs: row.meanHeadersMs, firstTextMs: row.meanFirstTextMs, durationMs: row.meanDurationMs,
      outputTokensPerSecond: row.outputTokensPerSecond,
    };
    for (const [key, value] of Object.entries(metrics)) {
      if (Number.isFinite(value)) fields[prefix + "." + key] = value;
    }
  }
  return fields;
}

export function destination(env) {
  if (!env.LANGFUSE_PUBLIC_KEY || !env.LANGFUSE_SECRET_KEY) return;
  try {
    const url = new URL(env.LANGFUSE_BASE_URL || env.LANGFUSE_HOST);
    if (url.username || url.password || url.search || url.hash) return;
    if (url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))) return;
    return url.href.replace(/\/$/, "") + "/api/public/otel/v1/traces";
  } catch { return; }
}

export async function sendComparison(fields, url, env, signal, request = fetch) {
  const time = String(Date.now()) + "000000";
  const span = {
    name: "provider-loop.comparison", traceId: randomBytes(16).toString("hex"),
    spanId: randomBytes(8).toString("hex"), startTimeUnixNano: time, endTimeUnixNano: time,
    attributes: Object.entries(fields).map(([name, value]) => ({
      key: "langfuse.observation.metadata." + name,
      value: typeof value === "number" ? { doubleValue: value } : { stringValue: value },
    })),
  };
  const response = await request(url, {
    method: "POST", redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(4000)]),
    headers: {
      "Content-Type": "application/json", Authorization: "Bearer " + env.LANGFUSE_SECRET_KEY,
      "langfuse-project-id": env.LANGFUSE_PUBLIC_KEY, "x-langfuse-ingestion-version": "4",
    },
    body: JSON.stringify({ resourceSpans: [{ scopeSpans: [{ spans: [span] }] }] }),
  });
  if (!response.ok) throw new Error("HTTP " + response.status);
}
