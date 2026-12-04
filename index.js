import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import { openaiCodexProvider } from "@earendil-works/pi-ai/providers/openai-codex";

// Reviewed 2026-12-04 against the OpenAI Fast/Ultrafast guides and model catalog.
// Unknown models remain usable normally; do not infer speed from Responses support.
const fastModels = new Set([
  "gpt-6.2-astra", "gpt-6.2-sol", "gpt-6.1-sol", "gpt-6.1-terra",
  "gpt-6-astra", "gpt-6-sol", "gpt-6-luna",
  "gpt-5.6-sol", "gpt-5.6-terra", "gpt-5.6-luna",
  "gpt-5.5",
]);
const ultraModels = new Set(["gpt-6.2-astra", "gpt-6.2-sol", "gpt-6-astra", "gpt-6.1-sol"]);
const responses = new Set(["openai-responses", "openai-codex-responses"]);
const tiers = new Set(["default", "auto", "flex", "priority", "fast", "ultrafast"]);
const normalizeTier = tier => tier === "fast" ? "priority" : tier;
const list = value => new Set((value ?? "").split(",").map(s => s.trim()).filter(Boolean));

export function percentages(headers) {
  return ["primary", "secondary"].flatMap(window => {
    const raw = headers["x-codex-" + window + "-used-percent"];
    if (typeof raw !== "string" || !/^\d+(\.\d+)?$/.test(raw) || Number(raw) > 100) return [];
    const reset = headers["x-codex-" + window + "-reset-after-seconds"];
    const duration = headers["x-codex-" + window + "-window-minutes"];
    const extra = [];
    if (typeof duration === "string" && /^\d{1,6}$/.test(duration)) extra.push(duration + "m window");
    if (typeof reset === "string" && /^\d{1,8}$/.test(reset)) extra.push("reset in " + reset + "s");
    return [window + ": " + Number(raw) + "% used" + (extra.length ? " (" + extra.join(", ") + ")" : "")];
  });
}

export async function liveQuota(token, request = fetch) {
  const claim = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"));
  const account = claim?.["https://api.openai.com/auth"]?.chatgpt_account_id;
  if (typeof account !== "string" || !account) throw new Error("Missing Codex account");
  const res = await request("https://chatgpt.com/backend-api/wham/usage", {
    redirect: "error", signal: AbortSignal.timeout(8000),
    headers: { Authorization: "Bearer " + token, "ChatGPT-Account-Id": account }
  });
  if (!res.ok) throw new Error("Quota unavailable");
  const {rate_limit} = await res.json();
  return percentages(Object.fromEntries(["primary","secondary"].flatMap(w => {
    const window = rate_limit?.[w + "_window"];
    const prefix = "x-codex-" + w + "-";
    return [
      [prefix + "used-percent", String(window?.used_percent)],
      [prefix + "reset-after-seconds", String(window?.reset_after_seconds)],
      [prefix + "window-minutes", String(Number.isInteger(window?.limit_window_seconds) && window.limit_window_seconds % 60 === 0 ? window.limit_window_seconds / 60 : undefined)],
    ];
  })));
}

function accountNames(value = "personal,work") {
  const names = value.split(",").map(s => s.trim()).filter(Boolean);
  if (names.length > 12 || names.some(n => !/^[a-z][a-z0-9]{0,19}$/.test(n) || n === "codex")) {
    throw new Error("OPENAI_PI_ACCOUNTS: use up to 12 short lowercase names (not 'codex').");
  }
  return [...new Set(names)];
}

export function supportedSpeeds(model, provider, policy = {}) {
  if (!responses.has(model.api)) return [];
  const modes = ["default", "auto"];
  if (policy.standardOnly?.has(provider)) return modes;
  if (fastModels.has(model.id)) modes.push("priority");
  if (ultraModels.has(model.id) && policy.ultrafast?.has(provider)) modes.push("ultrafast");
  return modes;
}

export default function activate(pi) {
  return registerAccounts(pi, [openaiProvider, openaiCodexProvider], process.env.OPENAI_PI_ACCOUNTS, {
    standardOnly: list(process.env.OPENAI_PI_STANDARD_ONLY_PROVIDERS),
    ultrafast: list(process.env.OPENAI_PI_ULTRAFAST_PROVIDERS),
  });
}

export function registerAccounts(pi, factories, accounts, policy = {}) {
  const providers = new Map(), codex = new Set(), overrides = new Map();
  let quotas = new Map(), observations = new Map();
  for (const factory of factories) {
    const base = factory();
    for (const slot of [null, ...accountNames(accounts)]) {
      const id = slot ? base.id + "-" + slot : base.id;
      const name = slot ? base.name + " (" + slot + ")" : base.name;
      if (base.id === "openai-codex") codex.add(id);

      // Compute against the current native catalog rather than freezing its initial model list.
      const catalog = () => {
        const chat = base.getModels().map(m => ({ ...m, provider: id }));
        const originalIds = new Set(chat.map(m => m.id));
        const aliases = new Map();
        for (const m of chat) {
          const available = supportedSpeeds(m, id, policy);
          for (const [suffix, tier, label] of [["fast", "priority", "Fast"], ["ultrafast", "ultrafast", "Ultrafast"]]) {
            const alias = m.id + "-" + suffix;
            if (available.includes(tier) && !originalIds.has(alias)) aliases.set(alias, { model: m, tier, label });
          }
        }
        const models = [...chat, ...Array.from(aliases, ([alias, entry]) => ({
          ...entry.model, id: alias, name: entry.model.name + " · " + entry.label,
        }))];
        return { chat, aliases, models };
      };
      providers.set(id, catalog);
      const auth = { ...base.auth };
      if (slot && base.id === "openai") delete auth.oauth;
      else if (slot && auth.oauth) auth.oauth = { ...auth.oauth, name };
      if (slot && auth.apiKey) {
        const original = auth.apiKey;
        auth.apiKey = { ...original, name, resolve: args => args.credential?.key ? original.resolve(args) : undefined };
      }
      const wrap = stream => (model, context, opts = {}) => {
        const { aliases, chat } = catalog();
        const original = aliases.get(model.id);
        if (!original && !chat.some(m => m.id === model.id) && /-(?:fast|ultrafast)$/.test(model.id)) {
          throw new Error("Speed alias is no longer available; select a supported model again.");
        }
        // Keep model overrides and the selected account's provider identity; strip only the local alias.
        const wire = original ? { ...model, id: original.model.id, name: original.model.name } : model;
        const isResponses = responses.has(wire.api);
        const key = id + "/" + wire.id;
        const requested = isResponses
          ? normalizeTier(original?.tier ?? overrides.get(key) ?? opts.serviceTier ?? "default")
          : undefined;
        if (isResponses && (!tiers.has(requested) ||
          ((requested === "priority" || requested === "ultrafast") && !supportedSpeeds(wire, id, policy).includes(requested)) ||
          (policy.standardOnly?.has(id) && requested !== "default"))) {
          throw new Error("Requested service tier is not enabled for " + key);
        }

        const sessionQuotas = quotas, sessionObservations = observations;
        let reported;
        return stream(wire, context, {
          ...opts, ...(isResponses && { serviceTier: requested }),
          async onPayload(payload, m) {
            const result = await opts.onPayload?.(payload, m) ?? payload;
            // Do not permit a payload callback to bypass the validated account/model speed.
            return isResponses ? { ...result, model: wire.id, service_tier: requested } : result;
          },
          async onResponse(res, m) {
            const usage = percentages(res.headers);
            if (!codex.has(id)) {
              for (const name of ["requests", "tokens"]) {
                const remaining = res.headers["x-ratelimit-remaining-" + name];
                if (typeof remaining === "string" && /^\d{1,16}$/.test(remaining)) usage.push(name + " remaining: " + remaining);
              }
            }
            if (usage.length) sessionQuotas.set(id, new Date().toISOString() + " — " + usage.join(", "));
            await opts.onResponse?.(res, m);
          },
          async onProviderStreamEvent(event, m) {
            if (isResponses && ["response.created", "response.completed", "response.incomplete"].includes(event.type)) {
              const tier = event.response?.service_tier;
              if (tiers.has(tier)) reported = tier;
              // Only show a terminal event as completed. Codex may report default even for priority;
              // label the raw observation rather than claiming effective speed or billing.
              if (event.type !== "response.created") {
                sessionObservations.set(key, {
                  at: new Date().toISOString(), requested, reported,
                  terminal: event.type === "response.completed" ? "completed" : "incomplete",
                });
              }
            }
            await opts.onProviderStreamEvent?.(event, m);
          },
        });
      };
      pi.registerProvider({ ...base, id, name, auth,
        getModels: () => catalog().models,
        getAllModels: () => [...catalog().models, ...base.getAllModels().filter(m => m.type && m.type !== "chat").map(m => ({ ...m, provider: id }))],
        stream: wrap(base.stream), streamSimple: wrap(base.streamSimple) });
    }
  }
  pi.on("session_start", () => { quotas = new Map(); observations = new Map(); overrides.clear(); });

  function select(ctx) {
    const m = ctx.model, catalog = providers.get(m?.provider);
    if (!catalog || !responses.has(m.api)) return undefined;
    const alias = catalog().aliases.get(m.id);
    const model = alias?.model ?? m;
    return { key: m.provider + "/" + model.id, model, provider: m.provider, alias };
  }

  pi.registerCommand("codex-usage", { description: "Reported quota and API rate limits per account",
    handler: async (args, ctx) => {
      if (args.trim() === "live") {
        const id = ctx.model?.provider;
        if (!codex.has(id)) return ctx.ui.notify("Live subscription limits require a Codex provider, not an API key.", "warning");
        const readings = quotas;
        try {
          const auth = await ctx.modelRegistry.getProviderAuth(id);
          const usage = await liveQuota(auth?.auth.apiKey);
          if (!usage.length) throw new Error("No quota windows");
          readings.set(id, new Date().toISOString() + " — " + usage.join(", "));
        } catch { return ctx.ui.notify("No live reading for the selected Codex login.", "warning"); }
      } else if (args.trim()) return ctx.ui.notify("Use /codex-usage or /codex-usage live.", "warning");
      ctx.ui.notify([...providers.keys()].map(id => id + ": " + (quotas.get(id) ?? "not reported this session")).join("\n"), "info");
    }
  });

  function speedCommand(args, ctx, legacy = false) {
    const selection = select(ctx);
    if (!selection) return ctx.ui.notify("Select an OpenAI Responses model first.", "warning");
    const { key, model, provider, alias } = selection;
    const available = supportedSpeeds(model, provider, policy);
    const command = args.trim();
    if (command === "" || command === "status") {
      const o = observations.get(key);
      const selected = alias?.tier ?? overrides.get(key) ?? "default";
      const observed = o ? "\nLast " + o.terminal + ": " + o.at + " — requested " + o.requested + ", provider reported " + (o.reported ?? "unknown") : "\nNo terminal tier observation this session.";
      return ctx.ui.notify(key + ": selected " + selected + "\nAvailable requests: " + available.join(", ") + observed + "\nReported tier is not a billing receipt or latency guarantee.", "info");
    }
    const tier = normalizeTier(legacy ? ({on:"priority", off:"default"}[command]) : ({standard:"default",fast:"priority",ultrafast:"ultrafast",auto:"auto",default:"default"}[command]));
    if (!available.includes(tier) || (policy.standardOnly?.has(provider) && tier !== "default")) return ctx.ui.notify("Speed not enabled. Select an eligible model/account; use /openai-speed status.", "warning");
    if (alias) return ctx.ui.notify("The selected speed alias takes precedence. Select the ordinary model before changing its speed.", "warning");
    overrides.set(key, tier);
    ctx.ui.notify(key + ": " + tier + " requested (this session; account eligibility and charges may vary)", "info");
  }
  pi.registerCommand("openai-speed", { description: "standard|fast|ultrafast|auto|status for the selected account and model",
    handler: async (args, ctx) => speedCommand(args, ctx) });
  pi.registerCommand("codex-fast", { description: "on|off|status: compatibility command for the selected model/account",
    handler: async (args, ctx) => speedCommand(args, ctx, true) });
}
