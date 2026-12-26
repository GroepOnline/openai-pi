export function registerNameCommand(pi, { slots, names, hidden, naming }) {
  const { source, setFormat, setName, resolveName, rename, persistState } = naming;
  pi.registerCommand("codex-name", { description: "Customize or persist provider display names (/codex-name <name>, list, format, reset)",
    handler: async (args, ctx) => {
      const raw = (args ?? "").trim();
      if (!raw) return ctx.ui.notify("Use /codex-name <name>, /codex-name <provider|slot> <name>, /codex-name list, /codex-name format <tpl|reset>, or /codex-name reset.", "warning");
      if (raw === "list") {
        const lines = [...slots.values()].map(entry => {
          const src = source(entry);
          return entry.id + " → " + entry.spec.name + " (" + src + (hidden.has(entry.id) ? ", hidden" : "") + ")";
        });
        return ctx.ui.notify(lines.join("\n"), "info");
      }
      const parts = raw.split(/\s+/);
      if (parts[0] === "format" && parts.length >= 2) {
        const tpl = raw.slice("format".length).trim();
        const format = tpl.toLowerCase() === "reset" ? "" : tpl;
        setFormat(format);
        for (const entry of slots.values()) {
          if (!hidden.has(entry.id)) rename(entry, resolveName(entry));
        }
        return ctx.ui.notify(format ? "Provider name format set to: " + format : "Provider name format reset to default (linked email).", "info");
      }
      let targets = [];
      let value = raw;
      if (parts.length >= 2) {
        const first = parts[0];
        if (slots.has(first)) {
          targets = [slots.get(first)];
          value = raw.slice(first.length).trim();
        } else if (names.includes(first)) {
          targets = [...slots.values()].filter(e => e.slot === first && !hidden.has(e.id));
          value = raw.slice(first.length).trim();
        }
      }
      if (!targets.length) {
        const current = ctx?.model?.provider && slots.get(ctx.model.provider);
        if (!current) return ctx.ui.notify("Select an OpenAI provider first, or pass a provider/slot name.", "warning");
        targets = [current];
      }
      const updated = [];
      for (const entry of targets) {
        setName(entry, value);
        updated.push(entry.id + " -> " + entry.spec.name);
      }
      persistState();
      ctx.ui.notify(updated.join("\n"), "info");
    }
  });
}
