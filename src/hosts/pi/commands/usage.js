import { sessionUsageSnapshot } from "../../../core/tokens.js";
import { describeQuota } from "../../../providers/openai/quota.js";

function quotaText(reading) {
  if (!reading || typeof reading === "string") return reading;
  return reading.observedAt + " — " + describeQuota(reading).join(", ");
}

export function registerUsageCommand(pi, { slots, identities, ids, codex, labels, hidden, readLive, publish, headroomLine, getSession }) {
  const metadataMap = () => new Map([...slots.values()].map(entry => {
    const found = identities.get(entry.id);
    return [entry.id, {
      name: entry.spec.name,
      email: found?.email,
      plan: found?.plan,
      hidden: hidden.has(entry.id),
    }];
  }));

  pi.registerCommand("codex-usage", { description: "Reported subscription quota and API rate limits per account",
    handler: async (args, ctx) => {
      const { quotas: readings, tokens, quotaObservations } = getSession();
      if (args.trim() === "live") {
        const targets = [...codex].filter(id => !hidden.has(id));
        if (!targets.length) return ctx.ui.notify("No signed-in Codex account to read subscription limits for.", "warning");
        const failures = [];
        await Promise.all(targets.map(async id => {
          try {
            await readLive(ctx, id);
          } catch (error) {
            // Auth libraries can include response bodies and credentials in
            // error messages. Expose only status codes or a recovery action.
            const status = /^Quota unavailable \(HTTP (\d{3})\)$/.exec(error?.message ?? "")?.[1];
            const reason = status && status !== "401" && status !== "403" ? "quota HTTP " + status :
              error?.message === "no quota windows" ? "no quota windows reported" :
              "quota unavailable; check the connection and sign in again via /login";
            failures.push(id + ": " + reason);
          }
        }));
        publish();
        if (failures.length) {
          ctx.ui.notify(failures.join("\n"), "warning");
          if (failures.length === targets.length) return;
        }
      } else if (args.trim() === "json") {
        return ctx.ui.notify(JSON.stringify(sessionUsageSnapshot(ids, tokens, quotaObservations, metadataMap()), null, 2), "info");
      } else if (args.trim()) return ctx.ui.notify("Use /codex-usage, /codex-usage live or /codex-usage json.", "warning");
      const k = n => n >= 1000 ? (n / 1000).toFixed(1) + "k" : String(n);
      const lines = [...ids].map(id => {
        const who = id + (labels.get(id) ? " · " + labels.get(id) : "") + (hidden.has(id) ? " (no login)" : "");
        const t = tokens.get(id);
        if (!t.requests) return who + ": no tokens this session · " + (quotaText(readings.get(id)) ?? "quota not reported this session");
        const u = sessionUsageSnapshot([id], tokens, quotaObservations).accounts[0].usage;
        const fmt = n => n === null ? "unknown" : k(n);
        return who + ": " + (u.cachedPromptFraction === null ? "unknown" : Math.round(100 * u.cachedPromptFraction) + "%") + " of prompt cached · " + fmt(u.prompt) + " prompt · "
          + fmt(u.output) + " output (" + fmt(u.reasoning) + " reasoning) · " + t.requests + " requests\n"
          + id + " quota: " + (quotaText(readings.get(id)) ?? "not reported this session");
      });
      const tip = headroomLine();
      if (tip) lines.push(tip);
      ctx.ui.notify(lines.join("\n"), "info");
    }
  });
}
