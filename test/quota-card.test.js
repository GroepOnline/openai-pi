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
