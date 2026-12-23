import { quotaObservation, observationWindows } from "./quota.js";

export const responses = new Set(["openai-responses", "openai-codex-responses"]);

/**
 * Lifetimes for the two prompt-cache tiers Pi tracks. OpenAI caches a prefix for
 * five minutes by default and for 24 hours when retention is long, or for 30
 * minutes when the model accepts an explicit `prompt_cache_options.ttl`. Pi picks
 * the wire form from `compat.supportsExplicitPromptCacheMode`, so the declared
 * long tier has to follow the same flag: without a long tier, Pi has no lifetime
 * for long retention and silently stops warming the cache.
 */
export function promptCacheTiers(model) {
  return { short: 300, long: model?.compat?.supportsExplicitPromptCacheMode ? 1800 : 86400 };
}

export function createProvider(base, { id, slot, name, priority, getSession }) {
  // OpenAI caches every prompt prefix automatically for a few minutes; without a
  // declared lifetime Pi never warms an OpenAI entry. Conservative end of the published range.
  const chat = base.getModels().map(m => ({ ...m, provider: id, promptCache: m.promptCache ?? promptCacheTiers(m) }));
  const originalIds = new Set(chat.map(m => m.id));
  const aliases = new Map();
  for (const m of chat) {
    if (responses.has(m.api) && !originalIds.has(m.id + "-fast")) aliases.set(m.id + "-fast", m);
  }
  const models = [...chat, ...Array.from(aliases, ([alias, m]) => ({
    ...m, id: alias, name: m.name + " · Fast (priority)",
  }))];
  const all = [...models, ...base.getAllModels().filter(m => m.type && m.type !== "chat").map(m => ({ ...m, provider: id }))];
  const auth = { ...base.auth };
  if (slot && base.id === "openai") delete auth.oauth;
  else if (auth.oauth) auth.oauth = { ...auth.oauth, name };
  if (slot && auth.apiKey) {
    const original = auth.apiKey;
    // A named slot must not silently use the native OPENAI_API_KEY.
    auth.apiKey = { ...original, name, resolve: args => args.credential?.key ? original.resolve(args) : undefined };
  } else if (auth.apiKey && name !== base.name) {
    auth.apiKey = { ...auth.apiKey, name };
  }
  const wrap = stream => (model, context, opts = {}) => {
    const original = aliases.get(model.id);
    const wire = original ? { ...model, id: original.id, name: original.name } : model;
    const fast = responses.has(wire.api) && (Boolean(original) || priority.has(id));
    // Keep late responses bound to the session that sent the request.
    const { quotas, quotaObservations, windows } = getSession();
    return stream(wire, context, {
      ...opts, ...(fast && { serviceTier: "priority" }),
      async onPayload(payload, m) {
        const result = await opts.onPayload?.(payload, m) ?? payload;
        return fast ? { ...result, service_tier: "priority" } : result;
      },
      async onResponse(res, m) {
        const headers = res?.headers;
        if (headers) {
          const observation = quotaObservation(headers, { subscriptionOnly: base.id === "openai-codex" });
          if (observation) {
            quotaObservations.set(id, observation);
            const observed = observationWindows(observation);
            if (Object.keys(observed).length) windows.set(id, observed);
            // Format only when the user requests a report.
            quotas.set(id, observation);
          }
        }
        await opts.onResponse?.(res, m);
      }
    });
  };
  return { ...base, id, name, auth, getModels: () => models, getAllModels: () => all,
    stream: wrap(base.stream), streamSimple: wrap(base.streamSimple) };
}
