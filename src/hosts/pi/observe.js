import { registerPrivacy } from "./privacy.js";
import { registerFlow } from "./flow/controller.js";
import { registerData } from "./commands/data.js";
import { registerLoop } from "./commands/loop.js";
import { createPerformanceReport } from "../../core/performance.js";
import { registerProviderUsage } from "./commands/provider-usage.js";

// Pi streams one foreground assistant response per turn. A retry restarts the clock.
export function observeProviders(pi, now = () => performance.now()) {
  let report = createPerformanceReport();
  let pending;
  const privacy = registerPrivacy(pi);
  const data = registerData(pi);
  const flow = registerFlow(pi, data, () => report.snapshot());
  const loop = registerLoop(pi, data, flow, privacy);
  pi.on("before_provider_request", (event, ctx) => {
    const payload = privacy.clean(event.payload,"requests");
    pending = { start: now(), provider: ctx?.model?.provider };
    if (payload !== event.payload) return payload;
  });
  pi.on("after_provider_response", () => {
    if (pending) pending.headersMs = now() - pending.start;
  });
  pi.on("message_update", event => {
    if (!pending || pending.firstTextMs !== undefined) return;
    const update = event.assistantMessageEvent;
    if (update?.type === "text_delta" && update.delta) pending.firstTextMs = now() - pending.start;
  });
  registerProviderUsage(pi, () => report.snapshot());

  function finish(message) {
    if (!message || (message.role && message.role !== "assistant")) return;
    const sample = pending;
    pending = undefined;
    const timed = sample && (!sample.provider || sample.provider === message.provider);
    const observation = {
      provider: message.provider, model: message.model, usage: message.usage,
      stopReason: message.stopReason, durationMs: timed ? now() - sample.start : undefined,
      headersMs: timed ? sample.headersMs : undefined,
      firstTextMs: timed ? sample.firstTextMs : undefined,
    };
    flow.record(observation, message);
    report.record(observation);
    data.sample(observation);
    loop.finish(observation);
  }
  function reset(ctx) {
    privacy.reset();
    loop.reset(ctx);
    pending = undefined;
    report = createPerformanceReport();
    return data.start(ctx).then(() => flow.reset(ctx));
  }
  return { finish, reset, finalize: privacy.finalize, prepare: flow.prepare };
}
