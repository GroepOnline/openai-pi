import assert from "node:assert/strict";
import { test } from "node:test";
import { liveUsageObservation } from "../src/providers/openai/quota.js";
import { quotaCard, quotaFooter } from "../src/providers/openai/quota-card.js";

test("live observations keep exact reset and window, without inventing post-reset quota", () => {
  const now = 1765000000000;
  const observation = liveUsageObservation({windows:{
    primary:{percent:0,durationSeconds:18000,resetAt:now/1000+60},
    secondary:{percent:16,durationSeconds:604800},
  }},{observedAt:new Date(now).toISOString()});
  const args={id:"openai-codex-work",codex:true,plan:"team",observation};
  assert.match(quotaCard(args,now).lines[0],/5h .*100% left · resets in 1m/);
  assert.match(quotaCard(args,now+60000).lines[0],/reset passed · refresh/);
  assert.match(quotaFooter(observation,now+60000),/5h refresh · 7d 84% left/);
  assert.equal(quotaFooter(undefined),undefined);
});

test("all quota cards include configured accounts without observations, without resolving keys", async () => {
  const { registerUsageCommand } = await import("../src/hosts/pi/commands/usage.js");
  let handler;
  const pi = { registerCommand: (_name, command) => { handler = command.handler; } };
  const ids = new Set(["openai-ready", "openai-unused", "openai-unknown", "openai-hidden", "openai-observed"]);
  const observation = { source: "response-headers", observedAt: "2026-12-29T00:00:00Z",
    values: [{ dimension: "rate-limit-remaining", unit: "requests", value: 42 }] };
  registerUsageCommand(pi, {
    slots: new Map(), identities: new Map(), ids, codex: new Set(),
    hidden: new Set(["openai-hidden"]),
    readLive: () => assert.fail("all is a local view"),
    getSession: () => ({ tokens: new Map(), quotaObservations: new Map([["openai-observed", observation]]) }),
  });
  const messages = [];
  const ctx = {
    modelRegistry: {
      getProviderAuthStatus(id) {
        if (id === "openai-unknown") throw new Error("status unavailable");
        return { configured: id === "openai-ready" || id === "openai-hidden" };
      },
      getApiKeyForProvider: () => assert.fail("no key access for quota display"),
    },
    ui: { notify: message => messages.push(message) },
  };
  await handler("all", ctx);
  const result = messages.join("\n");
  assert.match(result, /OpenAI API · ready\nAPI rate limits not reported yet/);
  assert.match(result, /OpenAI API · observed\nAPI requests left: 42/);
  assert.doesNotMatch(result, /unused|unknown|hidden/);
});
