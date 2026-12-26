import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { diagnosticExcerpt, simpleExcerpt } from "../src/core/excerpt.js";
import { codemodePolicy, resolvePolicy, toolLimits } from "../src/core/tuning.js";
import { redact, redactText } from "../src/core/redact.js";
import { createOptimizer } from "../src/hosts/opencode/optimizer.js";
import { createLearnedReader } from "../src/storage/learned-reader.js";

test("diagnostic excerpts keep head, tail and error lines with a recall marker", () => {
  const text = "head\n".repeat(300) + "error: something failed at line 42\n" + "tail\n".repeat(300);
  const excerpt = diagnosticExcerpt(text, "call-1", 1200);
  assert.ok(excerpt.length <= 1200);
  assert.match(excerpt, /^head\n/);
  assert.match(excerpt, /error: something failed at line 42/);
  assert.match(excerpt, /flow_recall id=call-1 offset=/);
  assert.match(excerpt, /tail\n$/);
  assert.equal(simpleExcerpt("short", "call-2", 1200), "short");
  assert.match(simpleExcerpt(text, "call-2", 800, "provider_recall"), /provider_recall id=call-2/);
});

test("codemode limits are learned and resolved separately from bash with provenance", () => {
  const samples = Array.from({ length: 20 }, (_, i) => ({ bashSizes: [1000 + i * 10], codemodeSizes: [9000 + i * 100] }));
  const { limits, codemodeLimits } = toolLimits(samples);
  assert.ok(codemodeLimits.build.limit > limits.build.limit);
  assert.equal(codemodeLimits.build.calls, 20);
  assert.equal(codemodePolicy(samples, "build").limit, codemodeLimits.build.limit);

  const exact = {
    count: 4,
    limits: { lean: { calls: 20, limit: 6000 }, build: { calls: 20, limit: 8000 } },
    codemodeLimits: { lean: { calls: 20, limit: 12000 }, build: { calls: 20, limit: 16000 } },
  };
  const snapshots = {
    live: {
      policies: { [JSON.stringify(["cloudflare-workers-ai", "build"])]: exact },
      global: {
        limits: { lean: { calls: 20, limit: 5000 } },
        codemodeLimits: { lean: { calls: 20, limit: 11000 } },
      },
    },
  };
  const resolved = resolvePolicy(snapshots, "cloudflare-workers-ai", "build");
  assert.equal(resolved.origin, "recent");
  assert.equal(resolved.origins.bash, "recent");
  assert.equal(resolved.origins.codemode, "recent");
  assert.equal(resolved.limits, exact.limits);
  assert.equal(resolved.codemodeLimits, exact.codemodeLimits);

  const fallback = resolvePolicy(snapshots, "unknown-provider", "lookup");
  assert.equal(fallback.origins.bash, "recent aggregate");
  assert.equal(fallback.origins.codemode, "recent aggregate");
  assert.equal(fallback.limits, snapshots.live.global.limits);
  assert.equal(fallback.codemodeLimits, snapshots.live.global.codemodeLimits);
});

test("secret masking covers text and structured values while keeping references intact", () => {
  const text = "Authorization: Bearer abcdefghijklmnopqrstuvwxyz\napi_key = sk-1234567890abcdefghijklmnop\n";
  const masked = redactText(text);
  assert.doesNotMatch(masked, /abcdefghijklmnopqrstuvwxyz|sk-1234567890/);
  assert.match(masked, /\[REDACTED\]/);
  const clean = redact({
    authorization: "Bearer top-secret-value",
    note: "token=supersecretvalue123",
    safe: "${API_KEY}",
    thoughtSignature: "opaque-signature",
  });
  assert.equal(clean.authorization, "[REDACTED]");
  assert.doesNotMatch(clean.note, /supersecretvalue123/);
  assert.equal(clean.safe, "${API_KEY}");
  assert.equal(clean.thoughtSignature, "opaque-signature");
});

test("secret masking preserves signed thinking blocks for replay while redacting unsigned thinking and text", () => {
  const signedPi = {
    type: "thinking",
    thinking: "password=supersecretvalue123",
    thinkingSignature: "sig-pi-opaque-123",
  };
  const signedAnthropic = {
    type: "thinking",
    thinking: "api_key=sk-1234567890abcdefghijklmnop",
    signature: "sig-anthropic-opaque-456",
  };
  const unsigned = {
    type: "thinking",
    thinking: "password=supersecretvalue123",
    thinkingSignature: "",
  };
  const message = {
    role: "assistant",
    content: [
      signedPi,
      signedAnthropic,
      unsigned,
      { type: "text", text: "token=supersecretvalue123" },
    ],
  };
  const clean = redact(message);
  assert.strictEqual(clean.content[0], signedPi);
  assert.equal(clean.content[0].thinking, "password=supersecretvalue123");
  assert.equal(clean.content[0].thinkingSignature, "sig-pi-opaque-123");
  assert.strictEqual(clean.content[1], signedAnthropic);
  assert.equal(clean.content[1].signature, "sig-anthropic-opaque-456");
  assert.doesNotMatch(clean.content[2].thinking, /supersecretvalue123/);
  assert.match(clean.content[2].thinking, /\[REDACTED\]/);
  assert.doesNotMatch(clean.content[3].text, /supersecretvalue123/);
  assert.match(clean.content[3].text, /\[REDACTED\]/);
});

test("OpenCode optimizer compacts codemode results, masks secrets and recalls originals", () => {
  const optimizer = createOptimizer({
    contextWindow: 128000,
    policy: () => ({
      limits: { build: { limit: 3000 } },
      codemodeLimits: { build: { limit: 4000 } },
    }),
  });
  const secret = "sk-1234567890abcdefghijklmnop";
  const body = "debug line\n".repeat(400) + "error: build failed\n" + "token=" + secret + "\n" + "end line\n".repeat(2000);
  const messages = [{
    role: "tool",
    content: [{ type: "tool-result", id: "call-9", name: "execute", result: { type: "text", value: body } }],
  }];
  const event = { sessionID: "s1", model: { providerID: "cloudflare-workers-ai" }, system: "", messages };
  const changed = optimizer.context(event);
  assert.ok(changed);
  assert.ok(changed.omitted > 0);
  assert.ok(changed.compacted >= 1);
  const value = event.messages[0].content[0].result.value;
  assert.ok(value.length < body.length);
  assert.match(value, /provider_recall id=call-9/);
  assert.match(value, /error: build failed/);
  assert.doesNotMatch(value, /sk-1234567890/);
  const recalled = optimizer.recall("s1", { id: "call-9", query: "error: build failed" });
  assert.match(recalled.content, /error: build failed/);
  assert.doesNotMatch(recalled.content, /sk-1234567890/);
  const report = optimizer.read("s1");
  assert.equal(report.profile, "build");
  assert.equal(report.requests, 1);
  assert.ok(report.byTool.codemode > 0);
});

test("OpenCode optimizer replaces identical read results with a recall reference", () => {
  const optimizer = createOptimizer();
  const same = "same content\n".repeat(100);
  const messages = [{
    role: "tool",
    content: [
      { type: "tool-result", id: "read-1", name: "read", result: { type: "text", value: same } },
      { type: "tool-result", id: "read-2", name: "read", result: { type: "text", value: same } },
    ],
  }];
  const event = { sessionID: "s2", model: { providerID: "p" }, messages };
  const changed = optimizer.context(event);
  assert.equal(changed.duplicates, 1);
  assert.equal(event.messages[0].content[0].result.value, same);
  assert.match(event.messages[0].content[1].result.value, /identical to an earlier tool result; full text: provider_recall id=read-2/);
});

test("learned reader never creates a missing database and falls back to defaults", async () => {
  const dir = mkdtempSync(join(tmpdir(), "openai-pi-reader-"));
  const path = join(dir, "missing.sqlite");
  const reader = await createLearnedReader(path);
  const policy = reader.policy("unknown-provider", "lookup");
  assert.equal(policy.origins.bash, "defaults");
  assert.equal(policy.origins.codemode, "defaults");
  assert.equal(reader.status().connected, false);
  assert.equal(existsSync(path), false);
  reader.close();
});
