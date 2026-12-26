import { footerText } from "../../../providers/openai/footer.js";

export function registerAccountsCommand(pi, { slots, hidden, identities, syncAccounts, publish, headroomLine, getSession }) {
  pi.registerCommand("codex-accounts", { description: "Refresh and inspect signed-in accounts, display names, duplicates, and headroom",
    handler: async (args, ctx) => {
      const arg = (args ?? "").trim();
      if (arg && arg !== "refresh") {
        return ctx.ui.notify("Use /codex-accounts or /codex-accounts refresh.", "warning");
      }
      await syncAccounts(ctx);
      publish();
      const { windows, active } = getSession();
      const byAccount = new Map();
      for (const entry of slots.values()) {
        if (hidden.has(entry.id)) continue;
        const acct = identities.get(entry.id)?.account;
        if (!acct) continue;
        const list = byAccount.get(acct) ?? [];
        list.push(entry.id);
        byAccount.set(acct, list);
      }
      const lines = [...slots.values()].map(entry => {
        const isHidden = hidden.has(entry.id);
        const found = identities.get(entry.id);
        const quota = !isHidden && windows.get(entry.id) ? footerText(windows.get(entry.id)) : "";
        const mark = entry.id === active ? "* " : "  ";
        const acct = found?.email ? found.email + (found.plan ? " (" + found.plan + ")" : "") : isHidden ? "no login" : "API key / unknown";
        return mark + entry.id + " → " + entry.spec.name + " · " + acct + (quota ? " · " + quota : "");
      });
      for (const [, dupes] of byAccount) {
        if (dupes.length > 1) lines.push("Duplicate account login: " + dupes.join(", "));
      }
      const tip = headroomLine();
      if (tip) lines.push(tip);
      ctx.ui.notify(lines.join("\n"), "info");
    }
  });
}
