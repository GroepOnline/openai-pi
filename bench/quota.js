#!/usr/bin/env node
// What the extension costs per response, and per message, measured instead of
// assumed: every path here runs inside a live session's request, so a
// regression is latency the user feels.
//
//   node bench/quota.js            report
//   node bench/quota.js --check    exit 1 when a path is slower than its bound
//
// The bounds are deliberately loose (CI machines are noisy and shared): they
// catch an accidental parse of the whole header set per token, not a 20% drift.
import { performance } from "node:perf_hooks";
import { quotaObservation, describeQuota, addMessageUsage, emptyUsage, sessionUsageSnapshot } from "../usage.js";
import { footerText, registerAccounts } from "../index.js";

const INT_1_6 = /^\d{1,6}$/, INT_1_12 = /^\d{1,12}$/, INT_1_16 = /^\d{1,16}$/;

const HEADERS = {
  "x-codex-primary-used-percent": "55", "x-codex-primary-window-minutes": "300", "x-codex-primary-reset-at": "1797160140",
  "x-codex-secondary-used-percent": "16", "x-codex-secondary-window-minutes": "10080", "x-codex-secondary-reset-at": "1797717561",
  "x-codex-credits-has-credits": "false", "x-codex-credits-balance": "1234",
  "x-codex-rate-limit-reached-type": "",
  "x-ratelimit-remaining-requests": "42", "x-ratelimit-remaining-tokens": "999999",
  "content-type": "text/event-stream", "openai-model": "fixture",
};

const CASES = [
  // name, iterations, microseconds per iteration bound, function
  ["observation + text (per response)", 20000, 40, () => describeQuota(quotaObservation(HEADERS))],
  ["observation only (per response)", 20000, 30, () => quotaObservation(HEADERS)],
  ["footer text (per status publish)", 50000, 5, () => footerText(WINDOWS)],
  ["token accounting (per message)", 50000, 5, () => addMessageUsage(TOTALS[0], MESSAGE)],
  ["session snapshot (12 accounts)", 2000, 200, () => sessionUsageSnapshot(IDS, TOKENS, QUOTAS)],
  // Not a path the extension runs: the cost it used to pay, four times per
  // response, before the patterns were compiled once at module load.
  ["why: RegExp per header (4 per call)", 20000, 40, () => [INT_1_6, INT_1_12, INT_1_16, INT_1_16].map(() => new RegExp("^\\d{1,16}$"))],
];

const WINDOWS = { primary: { percent: 55, size: "5h" }, secondary: { percent: 16, size: "7d" } };
const MESSAGE = { usage: { input: 1000, cacheRead: 9000, cacheWrite: 0, output: 50, reasoning: 20 } };
const TOTALS = Array.from({ length: 12 }, () => emptyUsage());
const IDS = Array.from({ length: 12 }, (_, i) => "openai-codex-" + i);
const TOKENS = new Map(IDS.map(id => [id, { ...emptyUsage(), requests: 100, input: 1e6, cacheRead: 9e6, output: 1e4 }]));
const QUOTAS = new Map(IDS.map(id => [id, quotaObservation(HEADERS)]));

// The end-to-end path: a wrapped provider stream, the way a real request runs
// it, over the twelve slots this extension registers by default.
function fakeProvider(id) {
  const models = [{ id: "fixture", api: "openai-codex-responses", provider: id, name: "Fixture" }];
  return () => ({
    id, name: id, getModels: () => models, getAllModels: () => models,
    auth: { oauth: { login: async () => {} } },
    // Stands in for a provider transport that has just received a response.
    stream: async (_model, _context, opts) => { await opts?.onResponse?.({ headers: HEADERS }); return {}; },
    streamSimple: async (_model, _context, opts) => { await opts?.onResponse?.({ headers: HEADERS }); return {}; },
  });
}
const fakePi = { providers: new Map(), registerProvider(spec) { this.providers.set(spec.id, spec); }, unregisterProvider(id) { this.providers.delete(id); }, registerCommand() {}, on() {} };
registerAccounts(fakePi, [fakeProvider("openai"), fakeProvider("openai-codex")], "personal,work");
const wrapped = fakePi.providers.get("openai-codex-work");
CASES.push(
  ["end-to-end onResponse (wrapped slot)", 5000, 200, () => wrapped.stream(wrapped.getModels()[0], {}, {})],
  ["model catalog (12 slots x catalog)", 200, 2000, () => [...fakePi.providers.values()].map(spec => spec.getModels().length)],
);

const check = process.argv.includes("--check");
const ROUNDS = 7, ITERATIONS = 5000;
const median = values => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
};

let failed = false;
const rows = [];
for (const [name, , boundUs, fn] of CASES) {
  for (let warm = 0; warm < 2000; warm++) fn();
  const rounds = [];
  for (let round = 0; round < ROUNDS; round++) {
    const start = performance.now();
    for (let i = 0; i < ITERATIONS; i++) fn();
    rounds.push(((performance.now() - start) * 1000) / ITERATIONS);
  }
  // Median of rounds: a single round on a shared machine is noise, and the
  // minimum hides the cost of a cold path that runs once per response.
  const usPerOp = median(rounds);
  const overBound = usPerOp > boundUs;
  if (overBound) failed = true;
  rows.push({ name, usPerOp, spreadUs: Math.max(...rounds) - Math.min(...rounds), opsPerSecond: 1e6 / usPerOp, boundUs, overBound });
}

if (check) {
  for (const row of rows) {
    console.log(`${row.overBound ? "SLOW" : "ok  "} ${row.usPerOp.toFixed(2).padStart(8)} µs  ${row.name}  (bound ${row.boundUs} µs)`);
  }
  process.exit(failed ? 1 : 0);
}

const width = Math.max(...rows.map(row => row.name.length));
console.log("path".padEnd(width) + "   median µs/op   spread       ops/s   bound");
for (const row of rows) {
  console.log(
    row.name.padEnd(width) + "  " + row.usPerOp.toFixed(3).padStart(11) + "  " +
    row.spreadUs.toFixed(3).padStart(7) + "  " +
    Math.round(row.opsPerSecond).toLocaleString("en-US").padStart(11) + "  " +
    String(row.boundUs).padStart(4) + " µs" + (row.overBound ? "  OVER" : ""),
  );
}
console.log("\n" + ROUNDS + " rounds of " + ITERATIONS.toLocaleString("en-US") + " iterations, median of the round means.");
console.log("\nA response is parsed once: quotaObservation reads the header set, describeQuota renders it,");
console.log("and the footer reuses the same windows. Per-response cost is the number that matters:");
console.log("it runs on every request of every session.");
