import { footerText } from "../../../providers/openai/footer.js";
import { rankAccountsByHeadroom } from "../../../providers/openai/quota.js";

// Other providers opt in by grouping existing Pi provider IDs. Never infer
// an account relationship from a common model name or provider prefix.
function members(active, slots, pools) {
  const family = slots.get(active)?.family;
  if (family) return [...slots.values()].filter(entry => entry.family === family);
  const ids = Object.values(pools).find(group => Array.isArray(group) && group.includes(active));
  return [...new Set(ids ?? [active])]
    .filter(id => typeof id === "string" && !slots.has(id))
    .map(id => ({ id }));
}

function available(ctx, entries, hidden) {
  return entries.filter(({ id }) =>
    !hidden.has(id) && ctx.modelRegistry.getProviderAuthStatus(id)?.configured &&
    ctx.modelRegistry.find(id, ctx.model.id)?.api === ctx.model.api);
}

function groupAccount(naming, active, target, unlink) {
  const { pools } = naming;
  const groupOf = id => Object.keys(pools).find(k => Array.isArray(pools[k]) && pools[k].includes(id));
  const own = groupOf(active);
  const other = groupOf(target);
  if (unlink) {
    if (!own || own !== other) return "That login is not in this group.";
    const remaining = pools[own].filter(id => id !== target);
    if (remaining.length < 2) delete pools[own];
    else pools[own] = remaining;
  } else {
    if (other) return other === own ? "Already linked." : "Unlink that login from its current group first.";
    if (own) pools[own].push(target);
    else {
      let n = 1;
      while (Object.hasOwn(pools, "group" + n)) n++;
      pools["group" + n] = [active, target];
    }
  }
  const saved = naming.persistState();
  return (unlink ? "Unlinked " : "Linked ") + target + (saved ? " · saved" : " · session only");
}

function fresh(observation) {
  const age = Date.now() - Date.parse(observation?.observedAt);
  return age >= 0 && age < 5 * 60_000;
}

function bestAccount(entries, session, identities, active, automatic) {
  const observations = session.quotaObservations;
  const recent = entries.map(entry => entry.id).filter(id => fresh(observations.get(id)));
  const ranked = rankAccountsByHeadroom(recent, observations);
  const current = ranked.find(row => row.id === active);
  if (automatic && !current?.limited) return;
  const account = identities.get(active)?.account;
  const best = ranked.find(row => !row.limited &&
    (row.id === active || !account || identities.get(row.id)?.account !== account));
  if (!best) return;
  return current && !current.limited && current.maxUsed === best.maxUsed ? active : best.id;
}

export function registerAccountPicker(pi, { slots, hidden, identities, naming, getSession, readLive }) {
  const label = id => slots.get(id)?.spec.name ?? naming.label(id);

  async function select(ctx, id) {
    if (id === ctx.model.provider) return;
    const model = ctx.modelRegistry.find(id, ctx.model.id);
    if (!model || model.api !== ctx.model.api || !await pi.setModel(model)) {
      ctx.ui.notify("Could not switch to " + id + ". Check /login and /model.", "warning");
      return;
    }
    ctx.ui.notify("Selected " + label(id) + " · " + id + "/" + model.id, "info");
  }

  async function selectAccount(_event, ctx) {
    const session = getSession();
    const active = ctx.model?.provider;
    if (!session.autoAccounts?.has(active)) return;
    const pool = members(active, slots, naming.pools).filter(entry => session.autoAccounts.has(entry.id));
    const choices = available(ctx, pool, hidden);
    const observations = session.quotaObservations;
    if (!fresh(observations.get(active)) || !rankAccountsByHeadroom([active], observations)[0]?.limited) return;
    // Only consult the subscription service when the active account actually
    // reaches its limit and no recent alternative is available.
    let id = bestAccount(choices, session, identities, active, true);
    if (!id && session.refreshedAtLimit !== observations.get(active)) {
      session.refreshedAtLimit = observations.get(active);
      const stale = choices.filter(entry => !fresh(observations.get(entry.id)));
      await Promise.allSettled(stale.map(entry => readLive(ctx, entry.id)));
      if (session !== getSession() || !session.autoAccounts?.has(active)) return;
      id = bestAccount(choices, session, identities, active, true);
    }
    if (id) await select(ctx, id);
  }

  pi.registerCommand("account", {
    description: "Pick an account for this model, name it, or use Codex best/auto/manual",
    async handler(args, ctx) {
      const session = getSession();
      const arg = args.trim();
      const warn = text => ctx.ui.notify(text, "warning");
      if (arg === "manual") {
        session.autoAccounts = undefined;
        return ctx.ui.notify("Manual account selection.", "info");
      }
      const active = ctx.model?.provider;
      if (!active) return warn("Select a model first.");
      const group = /^(link|unlink)\s+(\S+)$/.exec(arg);
      if (group) {
        const [, action, target] = group;
        if (target === active || slots.has(active) || slots.has(target))
          return warn("OpenAI groups are managed by Pi slots. Choose two different native provider IDs.");
        if (action === "link" && !available(ctx, [{ id: target }], hidden).length)
          return warn("Select a configured login with the same model and API.");
        return ctx.ui.notify(groupAccount(naming, active, target, action === "unlink"), "info");
      }
      const entries = members(active, slots, naming.pools);
      if (arg.startsWith("name ")) {
        const entry = entries.find(item => item.id === active);
        naming.setName(entry, arg.slice(5).trim());
        const saved = naming.persistState();
        return ctx.ui.notify(label(active) + (saved ? " · saved" : " · session only"), "info");
      }
      const choices = available(ctx, entries, hidden);
      let target;
      if (arg === "auto" || arg === "best") {
        if (slots.get(active)?.family !== "openai-codex") return warn("Quota selection requires a Codex model.");
        if (arg === "auto") {
          if (choices.length < 2) return warn("Sign in to at least two Codex accounts first.");
          session.autoAccounts = new Set(choices.map(entry => entry.id));
          return ctx.ui.notify("Auto on for this session: " + [...session.autoAccounts].join(", ") +
            ". At a reported limit, the next prompt may use another account. /account manual turns it off.", "info");
        }
        target = bestAccount(choices, session, identities, active, false);
        if (!target) return warn("No recent available quota. Run /codex-usage live.");
      } else if (arg) {
        target = choices.find(entry => entry.id === arg || entry.slot === arg)?.id;
        if (!target) return warn("No matching login for this model. Use /account to list choices.");
      } else {
        if (!choices.length) return warn("No matching accounts. Check /login.");
        const options = choices.map(({ id }) => [
          (id === active ? "* " : "") + label(id), id, footerText(session.windows.get(id)),
        ].filter(Boolean).join(" · "));
        if (!ctx.hasUI) return ctx.ui.notify(options.join("\n"), "info");
        const picked = await ctx.ui.select("Account for " + ctx.model.id, options);
        target = choices[options.indexOf(picked)]?.id;
        if (!target || session !== getSession()) return;
      }
      session.autoAccounts = undefined;
      if (target === active) return ctx.ui.notify("Already using " + label(active), "info");
      await select(ctx, target);
    },
  });
  return selectAccount;
}
