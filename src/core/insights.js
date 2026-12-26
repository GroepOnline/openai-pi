// Heuristics flag experiments. They cannot establish cache eligibility or cost.
export function insights(rows) {
  const findings = [];
  for (const row of rows) {
    const { provider, model, usage, firstTextSamples, firstTextTimeFraction } = row;
    const { requests, prompt, cachedPromptFraction, output, cacheRead } = usage;
    if (requests < 3) continue;
    const add = (kind, evidence, suggestion) => findings.push({ provider, model, kind, evidence, suggestion });
    if (prompt !== null && prompt / requests >= 2000 && cachedPromptFraction < 0.25) {
      add("cache", { requests, prompt, cacheRead, uncachedPrompt: prompt - cacheRead },
        "Check whether this model supports caching. Keep shared instructions and tool definitions stable; move changing context later.");
    }
    if (prompt !== null && prompt / requests >= 8000) {
      add("context", { requests, meanPrompt: Math.round(prompt / requests) },
        "Inspect repeated file dumps and tool results. Try targeted excerpts and compare uncached input on the same task.");
    }
    if (output !== null && output / requests >= 1000) {
      add("output", { requests, meanOutput: Math.round(output / requests) },
        "Try a concise response or patch-only output. Compare completion quality and output tokens on the same task.");
    }
    if (firstTextSamples >= 3 && row.meanFirstTextMs >= 1500 && firstTextTimeFraction >= 0.6) {
      const slowHeaders = row.headerSamples >= 3 && row.meanHeadersMs >= 0.6 * row.meanFirstTextMs;
      add("latency", { firstTextSamples, meanFirstTextMs: Math.round(row.meanFirstTextMs),
        waitPercent: Math.round(100 * firstTextTimeFraction) },
        slowHeaders
          ? "Response headers arrive late. Compare endpoint latency, retries and prompt size on the same task."
          : "Most time passes before visible text. Compare smaller prompts or a lower reasoning setting on a routine task.");
    }
  }
  return findings;
}
