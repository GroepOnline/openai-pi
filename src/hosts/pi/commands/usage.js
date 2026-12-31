import { sessionUsageSnapshot } from "../../../core/tokens.js";
import { quotaCard } from "../../../providers/openai/quota-card.js";

function isConfigured(registry, id) {
  try {
    return registry?.getProviderAuthStatus?.(id)?.configured === true;
  } catch {
    return false;
  }
}

export function registerUsageCommand(pi, { slots, identities, ids, codex, hidden, readLive, getSession }) {
  const metadataMap = () => new Map([...slots.values()].map(entry => {
    const found = identities.get(entry.id);
    return [entry.id, { name: entry.spec.name, email: found?.email, plan: found?.plan, hidden: hidden.has(entry.id) }];
  }));

  const snapshot = id => {
    if (!ids.has(id) || hidden.has(id)) return;
    const { tokens, quotaObservations } = getSession();
    const account = sessionUsageSnapshot([id], tokens, quotaObservations).accounts[0];
    return quotaCard({
      id, codex: codex.has(id), plan: identities.get(id)?.plan,
      observation: account.quota, usage: account.usage,
    });
  };

  pi.registerCommand("codex-usage", {
    description: "Active OpenAI quota · live refreshes it · all lists connected accounts",
    async handler(args, ctx) {
      const mode = args.trim();
      const id = ctx.model?.provider ?? getSession().active;
      const { tokens, quotaObservations } = getSession();
      if (mode === "json") {
        return ctx.ui.notify(JSON.stringify(sessionUsageSnapshot(ids, tokens, quotaObservations, metadataMap()), null, 2), "info");
      }
      if (!["", "live", "all"].includes(mode))
        return ctx.ui.notify("Use /codex-usage [live|all|json].", "warning");
      if (mode === "live") {
        if (!codex.has(id) || hidden.has(id))
          return ctx.ui.notify("Select a signed-in Codex model to refresh ChatGPT quota. API limits come from response headers.", "info");
        try {
          await readLive(ctx, id);
        } catch (error) {
          const status = /^Quota unavailable \(HTTP (\d{3})\)$/.exec(error?.message ?? "")?.[1];
          const reason = status === "401" || status === "403" || error?.message === "not signed in"
            ? "Sign-in required for this Codex account"
            : status ? "OpenAI returned HTTP " + status : "OpenAI quota unavailable";
          ctx.ui.notify(reason + " · previous reading unchanged", "warning");
          if (!quotaObservations.has(id)) return;
        }
      }
      const selected = mode === "all" ? [...ids].filter(account =>
        !hidden.has(account) && (identities.has(account) || quotaObservations.has(account) ||
          tokens.get(account)?.requests || isConfigured(ctx.modelRegistry, account))
      ) : [id];
      const cards = selected.map(snapshot).filter(Boolean);
      const lines = cards.map(card => [card.title, ...card.lines].join("\n"));
      if (mode !== "all" && codex.has(id) && lines.length)
        lines.push("Refresh: /codex-usage live");
      ctx.ui.notify(lines.join("\n\n") || (mode === "all" ? "No connected OpenAI accounts with usage to show." : "No active OpenAI account."), "info");
    },
  });
  return snapshot;
}
