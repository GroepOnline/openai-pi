import { registerAccountPicker } from "./commands/account.js";
import { observeProviders } from "./observe.js";
import { accountNames, defaultConfigPath } from "../../providers/openai/config.js";
import { identity } from "../../providers/openai/identity.js";
import { createNaming } from "./names.js";
import { providers } from "./pi-ai.js";
import { createProvider } from "../../providers/openai/slot.js";
import { emptyUsage, addMessageUsage } from "../../core/tokens.js";
import { rankAccountsByHeadroom, liveUsageObservation } from "../../providers/openai/quota.js";
import { liveQuota } from "../../providers/openai/live.js";
import { quotaFooter } from "../../providers/openai/quota-card.js";
import { registerUsageCommand } from "./commands/usage.js";
import { registerAccountsCommand } from "./commands/accounts.js";
import { registerFastCommand } from "./commands/fast.js";
import { registerNameCommand } from "./commands/name.js";

export default async function activate(pi, builtinProviders) {
  return registerAccounts(pi, await providers(builtinProviders), process.env.OPENAI_PI_ACCOUNTS, {
    providerNames: process.env.OPENAI_PI_PROVIDER_NAMES,
    providerNameFormat: process.env.OPENAI_PI_PROVIDER_NAME_FORMAT,
    configPath: defaultConfigPath(),
  });
}

function createSession(ids, ctx) {
  return {
    tokens: new Map([...ids].map(id => [id, emptyUsage()])),
    quotas: new Map(),
    quotaObservations: new Map(),
    windows: new Map(),
    quotaReads: new Map(),
    ui: ctx?.ui,
    active: ctx?.model?.provider,
  };
}

export function registerAccounts(pi, factories, accounts, options = {}) {
  const ids = new Set(), codex = new Set(), priority = new Set(), slots = new Map();
  const identities = new Map(), hidden = new Set();
  const naming = createNaming(pi, options, identities);
  const { rename, resolveName } = naming;
  let session = createSession(ids);
  const getSession = () => session;

  // One footer key for the selected account, so Pi's footer and Wishcraft's
  // extension statuses show the same quota without a second source of truth.
  const publish = () => {
    const { ui, active, quotaObservations } = session;
    if (!ui?.setStatus) return;
    const id = active && codex.has(active) && !hidden.has(active) ? active : undefined;
    const text = id && quotaFooter(quotaObservations.get(id));
    try {
      const slot = id?.slice("openai-codex-".length);
      ui.setStatus("codex", text && slot ? text.replace("Codex", "Codex " + slot) : text || undefined);
    } catch {
      // A late read after the session closed must not surface as an error.
    }
  };

  const names = accountNames(accounts);
  for (const factory of factories) {
    const base = factory();
    for (const slot of [null, ...names]) {
      const id = slot ? base.id + "-" + slot : base.id;
      const name = resolveName({ id, slot, base: base.name });
      ids.add(id);
      session.tokens.set(id, emptyUsage());
      if (base.id === "openai-codex") codex.add(id);
      const spec = createProvider(base, { id, slot, name, priority, getSession });
      slots.set(id, { id, slot, family: base.id, base: base.name, spec });
      pi.registerProvider(spec);
    }
  }

  const applyIdentity = (entry, token) => {
    const found = identity(token);
    if (found?.email) {
      identities.set(entry.id, found);
    } else {
      identities.delete(entry.id);
    }
    rename(entry, resolveName(entry));
    return found;
  };

  const syncAccounts = async (ctx, onSignedIn) => {
    const current = session;
    if (!ctx?.modelRegistry) return;
    for (const entry of slots.values()) {
      let status;
      try {
        status = ctx.modelRegistry.getProviderAuthStatus(entry.id);
      } catch {
        status = undefined;
      }
      // An unknown status keeps the slot: only an explicit "not configured" may hide it.
      if (entry.slot && status?.configured === false) {
        hidden.add(entry.id);
        identities.delete(entry.id);
        pi.unregisterProvider(entry.id);
        continue;
      }
      if (hidden.delete(entry.id)) pi.registerProvider(entry.spec);
      // Only Codex OAuth has identity claims and a subscription endpoint.
      // Pi owns API-key resolution for all other providers.
      if (!codex.has(entry.id) || status?.configured === false) continue;
      let token;
      try {
        token = await ctx.modelRegistry.getApiKeyForProvider(entry.id);
      } catch {
        token = undefined;
      }
      if (current !== session) return;
      const found = applyIdentity(entry, token);
      if (found?.email && codex.has(entry.id) && !hidden.has(entry.id)) onSignedIn?.(entry.id, token);
    }
  };

  const fetchLive = async (ctx, id, resolvedToken) => {
    const current = session;
    // getApiKeyForProvider resolves OAuth access (and refreshes) as well as API keys.
    const token = resolvedToken ?? await ctx.modelRegistry.getApiKeyForProvider(id);
    if (current !== session) return;
    if (!token) throw new Error("not signed in");
    const entry = slots.get(id);
    if (!resolvedToken && entry && !hidden.has(id)) applyIdentity(entry, token);
    const previous = current.quotaObservations.get(id);
    const reading = await liveQuota(token);
    if (current !== session || hidden.has(id) || current.quotaObservations.get(id) !== previous) return reading;
    if (!reading.lines.length) throw new Error("no quota windows");
    const observedAt = new Date().toISOString();
    current.quotas.set(id, observedAt + " — " + reading.lines.join(", "));
    const observation = liveUsageObservation(reading, { observedAt });
    if (observation) current.quotaObservations.set(id, observation);
    if (Object.keys(reading.windows).length) current.windows.set(id, reading.windows);
    if (current === session) publish();
    return reading;
  };

  const readLive = (ctx, id, token) => {
    const reads = session.quotaReads;
    if (reads.has(id)) return reads.get(id);
    const read = fetchLive(ctx, id, token).finally(() => reads.delete(id));
    reads.set(id, read);
    return read;
  };

  const headroomLine = () => {
    const visibleCodex = [...codex].filter(id => !hidden.has(id));
    const ranked = rankAccountsByHeadroom(visibleCodex, session.quotaObservations);
    if (ranked.length < 2) return "";
    const best = ranked[0];
    const bestName = slots.get(best.id)?.spec.name || best.id;
    const summary = best.limited
      ? "all observed Codex accounts are at limit"
      : bestName + " (" + best.id + ", max " + best.maxUsed + "% used)";
    return "Most headroom: " + summary;
  };

  const observer = observeProviders(pi);
  pi.on("session_start", async (_event, ctx) => {
    const opening = observer.reset(ctx);
    session = createSession(ids, ctx);
    serveCard();
    priority.clear();
    publish();
    // Start each read as soon as its credential resolves, without a second lookup.
    await syncAccounts(ctx, (id, token) => {
      readLive(ctx, id, token).catch(() => {});
    });
    await opening;
  });
  pi.on("model_select", (_event, ctx) => {
    session.ui = ctx?.ui ?? session.ui;
    session.active = ctx?.model?.provider;
    publish();
  });
  pi.on("message_end", (event, ctx) => {
    const update = observer.finalize(event.message);
    observer.finish(event.message);
    const total = session.tokens.get(event.message?.provider);
    const u = event.message?.usage;
    if (ctx?.ui) session.ui = ctx.ui;
    publish();
    if (total && u) addMessageUsage(total, event.message);
    return update;
  });

  const shared = { slots, hidden, identities, publish, headroomLine, getSession };
  const selectAccount = registerAccountPicker(pi, { slots, hidden, identities, naming, getSession, readLive });
  pi.on("before_agent_start", async (event, ctx) => {
    await selectAccount(event, ctx);
    await observer.prepare(event, ctx);
  });
  const quotaSnapshot = registerUsageCommand(pi, { ...shared, ids, codex, readLive });
  let offCard;
  const serveCard = () => {
    offCard?.();
    offCard = pi.events?.on("pi-control:provider-card:request", () => {
      const provider = session.active;
      const card = quotaSnapshot(provider);
      if (card) pi.events.emit("pi-control:provider-card", { version: 1, provider, ...card });
    });
  };
  pi.on("session_shutdown", () => { offCard?.(); offCard = undefined; });
  registerAccountsCommand(pi, { ...shared, syncAccounts });
  registerFastCommand(pi, { ids, priority });
  registerNameCommand(pi, { slots, names, hidden, naming });
}
