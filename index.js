import { openaiCodexProvider } from "@earendil-works/pi-ai/providers/openai-codex";

export function percentages(headers) {
  return ["primary", "secondary"].flatMap(window => {
    const raw = headers["x-codex-" + window + "-used-percent"];
    if (typeof raw !== "string" || !/^\d+(\.\d+)?$/.test(raw) || Number(raw) > 100) return [];
    return [window + ": " + Number(raw) + "% used"];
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
  return percentages(Object.fromEntries(["primary","secondary"].map(w =>
    ["x-codex-" + w + "-used-percent", String(rate_limit?.[w + "_window"]?.used_percent)])));
}

export default function activate(pi) {
  return registerAccounts(pi, openaiCodexProvider);
}

export function registerAccounts(pi, factory) {
  const quotas = new Map(), priority = new Set(), slots = new Set();
  for (const slot of ["personal", "work"]) {
    const id = "openai-codex-" + slot;
    slots.add(id);
    const base = factory();
    const models = base.getModels().map(m => ({ ...m, provider: id }));
    function wrap(fn) {
      return (model, context, opts = {}) => fn(model, context, {
        ...opts,
        async onPayload(payload, m) {
          const result = await opts.onPayload?.(payload, m) ?? payload;
          return priority.has(id) ? { ...result, service_tier: "priority" } : result;
        },
        async onResponse(response, m) {
          const usage = percentages(response.headers);
          if (usage.length) quotas.set(id, new Date().toISOString() + " — " + usage.join(", "));
          await opts.onResponse?.(response, m);
        }
      });
    }
    pi.registerProvider({ ...base, id, name: "OpenAI Codex (" + slot + ")",
      auth: { oauth: { ...base.auth.oauth, name: "OpenAI Codex (" + slot + ")" } },
      getModels: () => models, getAllModels: () => models,
      stream: wrap(base.stream), streamSimple: wrap(base.streamSimple)
    });
  }
  pi.on("session_start", () => { quotas.clear(); priority.clear(); });
  const native = new Set(["openai", "openai-codex"]);
  pi.on("before_provider_request", (event, ctx) => {
    const model = ctx.model;
    if (model && native.has(model.provider) && priority.has(model.provider)
        && ["openai-responses", "openai-codex-responses"].includes(model.api)
        && event.payload?.model === model.id) return { ...event.payload, service_tier: "priority" };
  });
  pi.registerCommand("codex-usage", { description: "Last reported quota per account slot (session only)",
    handler: async (args, ctx) => {
      if (args.trim() === "live") {
        const id = ctx.model?.provider;
        if (!slots.has(id) && id !== "openai-codex") return ctx.ui.notify("Live subscription limits require a Codex provider, not an API key.", "warning");
        try {
          const auth = await ctx.modelRegistry.getProviderAuth(id);
          const usage = await liveQuota(auth?.auth.apiKey);
          if (!usage.length) throw new Error("No quota windows");
          quotas.set(id, new Date().toISOString() + " — " + usage.join(", "));
        } catch { return ctx.ui.notify("No live reading for the selected Codex login.", "warning"); }
      } else if (args.trim()) return ctx.ui.notify("Use /codex-usage or /codex-usage live.", "warning");
      ctx.ui.notify([...new Set([...slots,...quotas.keys()])].map(id => id + ": " + (quotas.get(id) ?? "not reported this session")).join("\n"), "info");
    }
  });
  pi.registerCommand("codex-fast", { description: "on|off: request priority for OpenAI or Codex; higher charges may apply",
    handler: async (args, ctx) => {
      const id = ctx.model?.provider;
      if ((!slots.has(id) && !native.has(id)) || !["on","off"].includes(args.trim()))
        return ctx.ui.notify("Select an OpenAI Responses or Codex model, then /codex-fast on or off.", "warning");
      if (native.has(id) && !["openai-responses", "openai-codex-responses"].includes(ctx.model.api))
        return ctx.ui.notify("Priority is not supported by this extension for that API.", "warning");
      if (args.trim() === "on") priority.add(id); else priority.delete(id);
      ctx.ui.notify(id + ": priority " + (priority.has(id) ? "requested (account entitlement applies)" : "off"), "info");
    }
  });
}
