import { test } from "node:test";
import assert from "node:assert/strict";
import { emptyUsage, addUsage, quotaObservation, liveUsageObservation, observationWindows, rankAccountsByHeadroom, describeQuota, windowSize, resetLabel, sessionUsageSnapshot } from "../usage.js";
import { registerAccounts } from "../index.js";

test("typed local quota values do not mix units, invent data, or retain other headers", () => {
  const observed = quotaObservation({
    "x-codex-primary-used-percent": "0",
    "x-codex-secondary-used-percent": "101",
    "x-ratelimit-remaining-requests": "42",
    "x-ratelimit-remaining-tokens": "9007199254740999",
    authorization: "fixture-secret",
  }, { observedAt: "2026-12-12T12:00:00Z" });
  assert.deepEqual(observed, {
    source: "response-headers", observedAt: "2026-12-12T12:00:00Z",
    values: [
      { dimension: "subscription-used", window: "primary", unit: "percent", value: 0 },
      { dimension: "rate-limit-remaining", unit: "requests", value: 42 },
    ],
  });
  assert.equal(quotaObservation({ authorization: "fixture-secret" }), null);
  assert.equal(quotaObservation({ "x-ratelimit-remaining-requests": "3" }, { subscriptionOnly: true }), null);
});

test("live subscription windows become typed observations without losing a reached limit", () => {
  assert.deepEqual(liveUsageObservation({
    windows: { primary: { percent: 0, size: "5h" }, secondary: { percent: 16, size: "7d" } },
    limitReached: true, limitReachedType: "primary",
  }, { observedAt: "2026-12-13T12:00:00Z" }), {
    source: "live-subscription", observedAt: "2026-12-13T12:00:00Z",
    values: [
      { dimension: "subscription-used", window: "primary", unit: "percent", value: 0 },
      { dimension: "subscription-used", window: "secondary", unit: "percent", value: 16 },
      { dimension: "subscription-limit-reached", unit: "boolean", value: true, window: "primary" },
    ],
  });
});

test("unknown counters stay absent and invalid observations cannot poison or partially mutate totals", () => {
  const t = emptyUsage();
  assert.equal(addUsage(t, {}), false);
  assert.equal(addUsage(t, { input: 100, cacheRead: -1 }), false);
  assert.equal(addUsage(t, { input: "10" }), false);
  assert.deepEqual(t, emptyUsage());
  assert.equal(addUsage(t, { input: 179, cacheRead: 10624, cacheWrite: 0, output: 20, reasoning: 7 }), true);
  const snapshot = sessionUsageSnapshot(["openai-work", "openai-personal"], new Map([["openai-work", t]]), new Map());
  assert.equal(snapshot.accounts[0].usage.prompt, 10803);
  assert.equal(snapshot.accounts[0].usage.cachedPromptFraction, 10624/10803);
  assert.equal(snapshot.accounts[1].usage, null);
  assert.equal(snapshot.accounts[1].quota, null);
  assert.equal(addUsage(t, { input: 100, output: 5 }), true);
  const partial = sessionUsageSnapshot(["openai-work"], new Map([["openai-work", t]]), new Map()).accounts[0].usage;
  assert.equal(partial.prompt, null);
  assert.equal(partial.cacheRead, null);
  assert.equal(partial.reasoning, null);
  assert.equal(partial.cachedPromptFraction, null);
  assert.equal(addUsage(t, { input: null }), false);
});

test("JSON command is local, account-isolated, resets between sessions and never captures raw headers", async () => {
  const events = {}, commands = {}, registered = [];
  const pi = { on: (name, fn) => { events[name] = fn; }, registerCommand: (name, cmd) => { commands[name] = cmd; }, registerProvider: provider => registered.push(provider) };
  const model = { id: "fixture", api: "openai-responses", name: "Fixture" };
  const stream = (m, _c, opts) => ({ m, opts });
  registerAccounts(pi, [() => ({ id: "openai", name: "OpenAI", auth: {}, getModels: () => [model], getAllModels: () => [model], stream, streamSimple: stream })], "work,personal");
  const work = registered.find(p => p.id === "openai-work");
  const response = work.stream(work.getModels()[0], {}, {});
  await response.opts.onResponse({ headers: { "x-ratelimit-remaining-requests": "20", authorization: "fixture-secret" } });
  events.message_end({ message: { provider: work.id, usage: { input: 100, cacheRead: 200, cacheWrite: 0 } } });
  let raw;
  const ctx = { ui: { notify: message => { raw = message; } }, modelRegistry: { getProviderAuth: () => assert.fail("JSON must not read credentials") } };
  await commands["codex-usage"].handler("json", ctx);
  assert.ok(!raw.includes("fixture-secret"));
  const data = JSON.parse(raw);
  assert.equal(data.accounts.find(a => a.provider === work.id).usage.prompt, 300);
  assert.equal(data.accounts.find(a => a.provider === "openai-personal").usage, null);
  events.session_start();
  // A delayed response from the previous session must not repopulate current quota.
  await response.opts.onResponse({ headers: { "x-ratelimit-remaining-requests": "17" } });
  await commands["codex-usage"].handler("json", ctx);
  assert.ok(JSON.parse(raw).accounts.every(a => a.usage === null && a.quota === null));
});

test("an aborted zero-usage placeholder counts the request but leaves token counts unknown", () => {
  const events = {}, commands = {}, registered = [];
  const pi = { on: (name, fn) => { events[name] = fn; }, registerCommand: (name, cmd) => { commands[name] = cmd; }, registerProvider: provider => registered.push(provider) };
  const model = { id: "fixture", api: "openai-responses", name: "Fixture" };
  const stream = (m, _c, opts) => ({ m, opts });
  registerAccounts(pi, [() => ({ id: "openai", name: "OpenAI", auth: {}, getModels: () => [model], getAllModels: () => [model], stream, streamSimple: stream })], "work");
  const work = registered.find(p => p.id === "openai-work");
  events.message_end({ message: { provider: work.id, stopReason: "aborted", usage: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, reasoning: 0 } } });
  let raw;
  const ctx = { ui: { notify: message => { raw = message; } }, modelRegistry: {} };
  return commands["codex-usage"].handler("json", ctx).then(() => {
    const account = JSON.parse(raw).accounts.find(a => a.provider === work.id);
    assert.equal(account.usage.requests, 1);
    assert.equal(account.usage.prompt, null);
    assert.equal(account.usage.output, null);
  });
});

test("JSON command uses copyable multiline JSON", async () => {
  const events = {}, commands = {}, registered = [];
  const pi = { on: (name, fn) => { events[name] = fn; }, registerCommand: (name, cmd) => { commands[name] = cmd; }, registerProvider: provider => registered.push(provider) };
  const model = { id: "fixture", api: "openai-responses", name: "Fixture" };
  const stream = (m, _c, opts) => ({ m, opts });
  registerAccounts(pi, [() => ({ id: "openai", name: "OpenAI", auth: {}, getModels: () => [model], getAllModels: () => [model], stream, streamSimple: stream })], "work");
  let raw;
  const ctx = { ui: { notify: message => { raw = message; } }, modelRegistry: {} };
  await commands["codex-usage"].handler("json", ctx);
  assert.ok(raw.includes("\n  \"schemaVersion\""));
  assert.doesNotThrow(() => JSON.parse(raw));
});

test("windowSize rejects non-finite numbers and describeQuota handles limitReached without type", () => {
  assert.equal(windowSize(NaN), undefined);
  assert.equal(windowSize(Infinity), undefined);
  const obs = liveUsageObservation({ windows: {}, limitReached: true });
  assert.deepEqual(describeQuota(obs), ["limit reached"]);
});

test("delayed response from previous session does not leak footer windows into new session", async () => {
  const events = {}, registered = [], statuses = {};
  const pi = { on: (name, fn) => { events[name] = fn; }, registerCommand() {}, registerProvider: p => registered.push(p) };
  const model = { id: "fixture", api: "openai-codex-responses", name: "Fixture" };
  const stream = (m, _c, opts) => ({ m, opts });
  registerAccounts(pi, [() => ({ id: "openai-codex", name: "OpenAI Codex", auth: {}, getModels: () => [model], getAllModels: () => [model], stream, streamSimple: stream })], "work");
  const work = registered.find(p => p.id === "openai-codex-work");
  const stale = work.stream(work.getModels()[0], {}, {});
  const ctx = { model: { ...model, provider: work.id }, ui: { setStatus: (k, v) => { statuses[k] = v; } } };
  await events.session_start({}, ctx);
  await stale.opts.onResponse({ headers: { "x-codex-primary-used-percent": "99" } });
  events.message_end({ message: { provider: work.id } }, ctx);
  assert.equal(statuses.codex, undefined);
  await stale.opts.onResponse({});
});

test("quotaObservation accepts Fetch Headers instances and observationWindows derives footer state in one pass", () => {
  const h = new Headers({
    "X-Codex-Primary-Used-Percent": "45",
    "X-Codex-Primary-Window-Minutes": "300",
    "X-Codex-Rate-Limit-Reached-Type": "primary",
  });
  const obs = quotaObservation(h, { observedAt: "2026-12-20T00:00:00Z" });
  assert.deepEqual(observationWindows(obs), {
    primary: { percent: 45, size: "5h" },
    limitReached: true,
    limitReachedType: "primary",
  });
  assert.equal(resetLabel(30), "resets in <1m");
});

test("rankAccountsByHeadroom puts non-limited lowest-usage account first", () => {
  const obs = new Map([
    ["a", quotaObservation({ "x-codex-primary-used-percent": "100", "x-codex-secondary-used-percent": "10" })],
    ["b", quotaObservation({ "x-codex-primary-used-percent": "20", "x-codex-secondary-used-percent": "60" })],
    ["c", quotaObservation({ "x-codex-primary-used-percent": "30", "x-codex-secondary-used-percent": "25" })],
  ]);
  const ranked = rankAccountsByHeadroom(["a", "b", "c"], obs);
  assert.deepEqual(ranked.map(r => r.id), ["c", "b", "a"]);
  assert.equal(ranked[2].limited, true);
});
