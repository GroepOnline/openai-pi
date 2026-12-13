import { providers } from "./pi-ai.js";

import { emptyUsage, addMessageUsage, quotaObservation, describeQuota, sessionUsageSnapshot } from "./usage.js";

export function percentages(headers) {
  return describeQuota(quotaObservation(headers, { subscriptionOnly: true }));
}

export async function liveQuota(token, request = fetch) {
  return describeQuota(await liveQuotaObservation(token, request));
}

async function liveQuotaObservation(token, request = fetch) {
  const claim = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"));
  const account = claim?.["https://api.openai.com/auth"]?.chatgpt_account_id;
  if (typeof account !== "string" || !account) throw new Error("Missing Codex account");
  const res = await request("https://chatgpt.com/backend-api/wham/usage", {
    redirect: "error", signal: AbortSignal.timeout(8000),
    headers: { Authorization: "Bearer " + token, "ChatGPT-Account-Id": account }
  });
  if (!res.ok) throw new Error("Quota unavailable");
  const {rate_limit} = await res.json();
  return quotaObservation(Object.fromEntries(["primary","secondary"].map(w =>
    ["x-codex-" + w + "-used-percent", String(rate_limit?.[w + "_window"]?.used_percent)])),
    { subscriptionOnly: true, source: "live-subscription" });
}

const responses = new Set(["openai-responses", "openai-codex-responses"]);

function accountNames(value = "personal,work") {
  const names = value.split(",").map(s => s.trim()).filter(Boolean);
  if (names.length > 12 || names.some(n => !/^[a-z][a-z0-9]{0,19}$/.test(n) || n === "codex")) {
    throw new Error("OPENAI_PI_ACCOUNTS: use up to 12 short lowercase names (not 'codex').");
  }
  return [...new Set(names)];
}

export default async function activate(pi) {
  return registerAccounts(pi, await providers(), process.env.OPENAI_PI_ACCOUNTS);
}

export function registerAccounts(pi, factories, accounts) {
  const ids = new Set(), codex = new Set(), priority = new Set();
  let quotas = new Map(), tokens = new Map();
  const fresh = emptyUsage;
  const names = accountNames(accounts);
  for (const factory of factories) {
    const base = factory();
    for (const slot of [null, ...names]) {
      const id = slot ? base.id + "-" + slot : base.id;
      const name = slot ? base.name + " (" + slot + ")" : base.name;
      ids.add(id);
      tokens.set(id, fresh());
      if (base.id === "openai-codex") codex.add(id);
      // OpenAI caches every prompt prefix automatically for a few minutes; without a
      // declared lifetime Pi never warms an OpenAI entry. Conservative end of the published range.
      const chat = base.getModels().map(m => ({ ...m, provider: id, promptCache: m.promptCache ?? { short: 300 } }));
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
      else if (slot && auth.oauth) auth.oauth = { ...auth.oauth, name };
      if (slot && auth.apiKey) {
        const original = auth.apiKey;
        // A named slot must not silently use the native OPENAI_API_KEY.
        auth.apiKey = { ...original, name, resolve: args => args.credential?.key ? original.resolve(args) : undefined };
      }
      const wrap = stream => (model, context, opts = {}) => {
        const original = aliases.get(model.id);
        const wire = original ? { ...model, id: original.id, name: original.name } : model;
        const fast = responses.has(wire.api) && (Boolean(original) || priority.has(id));
        const sessionQuotas = quotas;
        return stream(wire, context, {
          ...opts, ...(fast && { serviceTier: "priority" }),
          async onPayload(payload, m) {
            const result = await opts.onPayload?.(payload, m) ?? payload;
            return fast ? { ...result, service_tier: "priority" } : result;
          },
          async onResponse(res, m) {
            const observation = quotaObservation(res.headers, { subscriptionOnly: codex.has(id) });
            if (observation) sessionQuotas.set(id, observation);
            await opts.onResponse?.(res, m);
          }
        });
      };
      pi.registerProvider({ ...base, id, name, auth, getModels: () => models, getAllModels: () => all,
        stream: wrap(base.stream), streamSimple: wrap(base.streamSimple) });
    }
  }
  pi.on("session_start", () => { quotas = new Map(); tokens = new Map([...ids].map(id => [id, fresh()])); priority.clear(); });
  pi.on("message_end", (event) => {
    const total = tokens.get(event.message?.provider);
    const u = event.message?.usage;
    if (!total || !u) return;
    addMessageUsage(total, event.message);
  });
  pi.registerCommand("codex-usage", { description: "Reported subscription quota and API rate limits per account",
    handler: async (args, ctx) => {
      if (args.trim() === "live") {
        const id = ctx.model?.provider;
        if (!codex.has(id)) return ctx.ui.notify("Live subscription limits require a Codex provider, not an API key.", "warning");
        const readings = quotas;
        try {
          const auth = await ctx.modelRegistry.getProviderAuth(id);
          const observation = await liveQuotaObservation(auth?.auth.apiKey);
          if (!observation) throw new Error("No quota windows");
          readings.set(id, observation);
        } catch { return ctx.ui.notify("No live reading for the selected Codex login.", "warning"); }
      } else if (args.trim() === "json") {
        return ctx.ui.notify(JSON.stringify(sessionUsageSnapshot(ids, tokens, quotas), null, 2), "info");
      } else if (args.trim()) return ctx.ui.notify("Use /codex-usage, /codex-usage live or /codex-usage json.", "warning");
      const quotaText = id => {
        const observation = quotas.get(id);
        return observation ? observation.observedAt + " — " + describeQuota(observation).join(", ") : "quota not reported this session";
      };
      const k = n => n >= 1000 ? (n / 1000).toFixed(1) + "k" : String(n);
      ctx.ui.notify([...ids].map(id => {
        const t = tokens.get(id);
        if (!t.requests) return id + ": no tokens this session · " + quotaText(id);
        const u = sessionUsageSnapshot([id], tokens, quotas).accounts[0].usage;
        const fmt = n => n === null ? "unknown" : k(n);
        return id + ": " + (u.cachedPromptFraction === null ? "unknown" : Math.round(100 * u.cachedPromptFraction) + "%") + " of prompt cached · " + fmt(u.prompt) + " prompt · "
          + fmt(u.output) + " output (" + fmt(u.reasoning) + " reasoning) · " + t.requests + " requests\n"
          + id + " quota: " + quotaText(id);
      }).join("\n"), "info");
    }
  });
  pi.registerCommand("codex-fast", { description: "on|off: request priority; higher charges may apply",
    handler: async (args, ctx) => {
      const m = ctx.model;
      if (!ids.has(m?.provider) || !responses.has(m.api) || !["on","off"].includes(args.trim()))
        return ctx.ui.notify("Select an OpenAI Responses model, then /codex-fast on or off.", "warning");
      if (args.trim() === "on") priority.add(m.provider); else priority.delete(m.provider);
      ctx.ui.notify(m.provider + ": " + (priority.has(m.provider) ? "priority requested" : "manual priority off; choose a model without -fast for standard service"), "info");
    }
  });
}
