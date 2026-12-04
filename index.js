import { openaiCodexProvider } from "@earendil-works/pi-ai/providers/openai-codex";

export function percentages(headers) {
  return ["primary", "secondary"].flatMap(window => {
    const raw = headers["x-codex-" + window + "-used-percent"];
    if (typeof raw !== "string" || !/^\d+(\.\d+)?$/.test(raw) || Number(raw) > 100) return [];
    return [window + ": " + Number(raw) + "% used"];
  });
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
  pi.registerCommand("codex-usage", { description: "Last reported quota per account slot (session only)",
    handler: async (_, ctx) => ctx.ui.notify([...slots].map(id => id + ": " + (quotas.get(id) ?? "not reported this session")).join("\n"), "info")
  });
  pi.registerCommand("codex-fast", { description: "on|off: request priority for this Codex slot; may consume more quota",
    handler: async (args, ctx) => {
      const id = ctx.model?.provider;
      if (!slots.has(id) || !["on","off"].includes(args.trim())) return ctx.ui.notify("Select a Codex account slot, then /codex-fast on or off.", "warning");
      if (args.trim() === "on") priority.add(id); else priority.delete(id);
      ctx.ui.notify(id + ": priority " + (priority.has(id) ? "requested (account entitlement applies)" : "off"), "info");
    }
  });
}
