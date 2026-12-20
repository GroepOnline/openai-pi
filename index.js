import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { providers } from "./pi-ai.js";
import {
  emptyUsage,
  addMessageUsage,
  quotaObservation,
  liveUsageObservation,
  observationWindows,
  rankAccountsByHeadroom,
  sessionUsageSnapshot,
  describeQuota,
  windowSize,
  resetLabel,
  headerGetter,
} from "./usage.js";
// The window and reset labels are also the extension's public helpers.
export { windowSize, resetLabel, rankAccountsByHeadroom };

/** Which account an access token really belongs to. Slot names say nothing about that. */
export function identity(token) {
  if (typeof token !== "string" || !token.includes(".")) return undefined;
  try {
    const claim = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"));
    const auth = claim?.["https://api.openai.com/auth"];
    return {
      account: auth?.chatgpt_account_id,
      email: claim?.["https://api.openai.com/profile"]?.email,
      plan: auth?.chatgpt_plan_type,
    };
  } catch {
    return undefined;
  }
}

/** Live subscription windows for one signed-in Codex account. Network read, never a prompt. */
export async function liveQuota(token, request = fetch) {
  const account = identity(token)?.account;
  if (typeof account !== "string" || !account) throw new Error("Missing Codex account");
  const res = await request("https://chatgpt.com/backend-api/wham/usage", {
    redirect: "error", signal: AbortSignal.timeout(8000),
    headers: { Authorization: "Bearer " + token, "ChatGPT-Account-Id": account }
  });
  if (!res.ok) throw new Error("Quota unavailable (HTTP " + res.status + ")");
  const body = await res.json();
  const limit = body?.rate_limit;
  const windows = {};
  const lines = ["primary", "secondary"].flatMap(name => {
    const window = limit?.[name + "_window"];
    const percent = window?.used_percent;
    if (typeof percent !== "number" || percent < 0 || percent > 100) return [];
    const size = windowSize(window.limit_window_seconds);
    const resetAfter = window.reset_after_seconds ?? (window.reset_at && window.reset_at - Date.now() / 1000);
    const reset = resetLabel(resetAfter);
    const resetAt = typeof window.reset_at === "number" ? window.reset_at
      : typeof window.reset_after_seconds === "number" ? Math.round(Date.now() / 1000 + window.reset_after_seconds) : undefined;
    windows[name] = { percent, size, ...(resetAt ? { resetAt } : {}) };
    return [[name + ": " + percent + "% used", size && "of " + size, reset].filter(Boolean).join(", ")];
  });
  if (limit?.limit_reached) {
    windows.limitReached = true;
    if (body?.rate_limit_reached_type) windows.limitReachedType = body.rate_limit_reached_type;
    lines.unshift("limit reached" + (body?.rate_limit_reached_type ? ": " + body.rate_limit_reached_type : ""));
  }
  return { lines, windows, limitReached: Boolean(limit?.limit_reached), limitReachedType: body?.rate_limit_reached_type };
}

// The app-server itself reads these names off every response (x-codex-<window>-…),
// so the footer can carry real window sizes without a network read.
function headerWindowSize(get, name) {
  const raw = get("x-codex-" + name + "-window-minutes");
  if (typeof raw !== "string" || !/^\d{1,6}$/.test(raw)) return undefined;
  const minutes = Number(raw);
  return minutes > 0 ? windowSize(minutes * 60) : undefined;
}

/** Percentages and window sizes from the response headers of a request that already ran. */
export function headerWindows(headers) {
  const get = headerGetter(headers);
  if (!get) return {};
  const windows = {};
  for (const name of ["primary", "secondary"]) {
    const raw = get("x-codex-" + name + "-used-percent");
    if (typeof raw !== "string" || !/^\d+(\.\d+)?$/.test(raw) || Number(raw) > 100) continue;
    windows[name] = { percent: Number(raw), size: headerWindowSize(get, name) };
  }
  return windows;
}

/**
 * Lifetimes for the two prompt-cache tiers Pi tracks. OpenAI caches a prefix for
 * five minutes by default and for 24 hours when retention is long, or for 30
 * minutes when the model accepts an explicit `prompt_cache_options.ttl`. Pi picks
 * the wire form from `compat.supportsExplicitPromptCacheMode`, so the declared
 * long tier has to follow the same flag: without a long tier, Pi has no lifetime
 * for long retention and silently stops warming the cache.
 */
export function promptCacheTiers(model) {
  return { short: 300, long: model?.compat?.supportsExplicitPromptCacheMode ? 1800 : 86400 };
}

/** Compact form for a Pi footer status. Plain text: Wishcraft renders extension statuses verbatim. */
export function footerText(windows, { now = Date.now() } = {}) {
  const parts = ["primary", "secondary"].flatMap(name => {
    const window = windows?.[name];
    if (!window || typeof window.percent !== "number") return [];
    // shortcut: Codex windows are the 5h primary and 7d secondary ones; a live
    // reading replaces these labels with the sizes the API itself reports.
    return [(window.size ?? (name === "primary" ? "5h" : "7d")) + " " + window.percent + "%"];
  });
  const limited = Boolean(windows?.limitReached)
    || windows?.primary?.percent >= 100
    || windows?.secondary?.percent >= 100;
  if (limited) {
    const type = windows?.limitReachedType;
    const resetTarget = (type && windows?.[type]?.resetAt)
      ?? (windows?.primary?.percent >= 100 ? windows.primary.resetAt : undefined)
      ?? (windows?.secondary?.percent >= 100 ? windows.secondary.resetAt : undefined)
      ?? windows?.primary?.resetAt
      ?? windows?.secondary?.resetAt;
    const reset = resetTarget ? resetLabel(resetTarget - now / 1000) : undefined;
    parts.push(reset ? "LIMIT " + reset : "LIMIT");
  }
  return parts.join(" · ");
}

const responses = new Set(["openai-responses", "openai-codex-responses"]);

function accountNames(value = "personal,work") {
  const names = value.split(",").map(s => s.trim()).filter(Boolean);
  if (names.length > 12 || names.some(n => !/^[a-z][a-z0-9]{0,19}$/.test(n) || n === "codex")) {
    throw new Error("OPENAI_PI_ACCOUNTS: use up to 12 short lowercase names (not 'codex').");
  }
  return [...new Set(names)];
}

/** Parse custom provider names from JSON or comma-separated key=value pairs. */
export function parseProviderNames(raw) {
  const map = new Map();
  if (!raw) return map;
  if (typeof raw === "object" && !Array.isArray(raw)) {
    for (const [k, v] of Object.entries(raw)) {
      const key = String(k).trim(), value = typeof v === "string" ? v.trim() : "";
      if (!key || !value) continue;
      map.set(key.includes("@") ? key.toLowerCase() : key, value);
    }
    return map;
  }
  if (typeof raw !== "string") return map;
  const trimmed = raw.trim();
  if (!trimmed) return map;
  if (trimmed.startsWith("{")) {
    try {
      return parseProviderNames(JSON.parse(trimmed));
    } catch {
      throw new Error("OPENAI_PI_PROVIDER_NAMES: invalid JSON object.");
    }
  }
  for (const part of trimmed.split(",")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim(), value = part.slice(eq + 1).trim();
    if (!key || !value) continue;
    map.set(key.includes("@") ? key.toLowerCase() : key, value);
  }
  return map;
}

/** Render a provider name template with {email}, {slot}, {base}, {id}, {plan}. */
export function formatProviderName(template, fields) {
  if (typeof template !== "string" || !template.trim()) return "";
  return template
    .replace(/\{(email|slot|base|id|plan)\}/g, (_, k) => fields?.[k] ?? "")
    .replace(/\s+/g, " ")
    .trim();
}

export function loadConfig(configPath) {
  if (!configPath) return { names: {}, format: "" };
  try {
    const parsed = JSON.parse(readFileSync(configPath, "utf8"));
    const names = parsed?.names && typeof parsed.names === "object" && !Array.isArray(parsed.names) ? parsed.names : {};
    const format = typeof parsed?.format === "string" ? parsed.format.trim() : "";
    return { names, format };
  } catch {
    return { names: {}, format: "" };
  }
}

export function saveConfig(configPath, config) {
  if (!configPath) return false;
  try {
    mkdirSync(dirname(configPath), { recursive: true });
    const tmp = configPath + "." + process.pid + ".tmp";
    const payload = {
      ...(config.format ? { format: config.format } : {}),
      names: config.names ?? {},
    };
    writeFileSync(tmp, JSON.stringify(payload, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
    renameSync(tmp, configPath);
    return true;
  } catch {
    return false;
  }
}

function defaultConfigPath() {
  return process.env.OPENAI_PI_CONFIG || join(homedir(), ".pi/agent/openai-pi.json");
}

export default async function activate(pi) {
  return registerAccounts(pi, await providers(), process.env.OPENAI_PI_ACCOUNTS, {
    providerNames: process.env.OPENAI_PI_PROVIDER_NAMES,
    providerNameFormat: process.env.OPENAI_PI_PROVIDER_NAME_FORMAT,
    configPath: defaultConfigPath(),
  });
}

export function registerAccounts(pi, factories, accounts, options = {}) {
  const ids = new Set(), codex = new Set(), priority = new Set(), slots = new Map(), labels = new Map();
  const identities = new Map(), runtimeNames = new Map();
  const configPath = typeof options?.configPath === "string" && options.configPath.trim() ? options.configPath.trim() : null;
  const persisted = loadConfig(configPath);
  const persistedNames = parseProviderNames(persisted.names);
  const configuredNames = parseProviderNames(options?.providerNames);
  const envFormat = typeof options?.providerNameFormat === "string" ? options.providerNameFormat.trim() : "";
  let runtimeFormat = "";
  let persistedFormat = persisted.format;
  const hidden = new Set();
  let quotas = new Map(), quotaObservations = new Map(), tokens = new Map(), windows = new Map(), ui, active;
  const fresh = emptyUsage;

  const persistState = () => {
    if (!configPath) return;
    const namesObj = Object.fromEntries(persistedNames.entries());
    saveConfig(configPath, { names: namesObj, format: persistedFormat });
  };

  // One footer key for the selected account, so Pi's footer and Wishcraft's
  // extension statuses show the same quota without a second source of truth.
  const publish = () => {
    if (!ui?.setStatus) return;
    const id = active && codex.has(active) && !hidden.has(active) ? active : undefined;
    const text = id && windows.get(id) ? footerText(windows.get(id)) : "";
    const label = id === "openai-codex" ? "codex" : id?.slice("openai-codex-".length);
    try {
      ui.setStatus("codex", text && label && label + " " + text || undefined);
    } catch {
      // A late read after the session closed must not surface as an error.
    }
  };

  const lookupMap = (map, entry, email) =>
    map.get(entry.id)
    ?? (email ? map.get(email.toLowerCase()) : undefined)
    ?? (entry.slot ? map.get(entry.slot) : undefined);

  const resolveName = entry => {
    const found = identities.get(entry.id);
    const fallback = entry.slot ? entry.base + " (" + entry.slot + ")" : entry.base;
    const fields = {
      id: entry.id,
      slot: entry.slot ?? "",
      base: entry.base,
      email: found?.email ?? "",
      plan: found?.plan ?? "",
    };
    const override = runtimeNames.get(entry.id)
      ?? lookupMap(configuredNames, entry, found?.email)
      ?? lookupMap(persistedNames, entry, found?.email);
    if (override) {
      if (override.includes("{email}") && !found?.email) return fallback;
      return formatProviderName(override, fields) || fallback;
    }
    if (found?.email) {
      const fmt = runtimeFormat || envFormat || persistedFormat;
      return (fmt ? formatProviderName(fmt, fields) : "") || found.email;
    }
    return fallback;
  };

  const names = accountNames(accounts);
  for (const factory of factories) {
    const base = factory();
    for (const slot of [null, ...names]) {
      const id = slot ? base.id + "-" + slot : base.id;
      const name = resolveName({ id, slot, base: base.name });
      ids.add(id);
      tokens.set(id, fresh());
      if (base.id === "openai-codex") codex.add(id);
      // OpenAI caches every prompt prefix automatically for a few minutes; without a
      // declared lifetime Pi never warms an OpenAI entry. Conservative end of the published range.
      const chat = base.getModels().map(m => ({ ...m, provider: id, promptCache: m.promptCache ?? promptCacheTiers(m) }));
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
      else if (auth.oauth) auth.oauth = { ...auth.oauth, name };
      if (slot && auth.apiKey) {
        const original = auth.apiKey;
        // A named slot must not silently use the native OPENAI_API_KEY.
        auth.apiKey = { ...original, name, resolve: args => args.credential?.key ? original.resolve(args) : undefined };
      } else if (auth.apiKey && name !== base.name) {
        auth.apiKey = { ...auth.apiKey, name };
      }
      const wrap = stream => (model, context, opts = {}) => {
        const original = aliases.get(model.id);
        const wire = original ? { ...model, id: original.id, name: original.name } : model;
        const fast = responses.has(wire.api) && (Boolean(original) || priority.has(id));
        const sessionQuotas = quotas, sessionQuotaObservations = quotaObservations, sessionWindows = windows;
        return stream(wire, context, {
          ...opts, ...(fast && { serviceTier: "priority" }),
          async onPayload(payload, m) {
            const result = await opts.onPayload?.(payload, m) ?? payload;
            return fast ? { ...result, service_tier: "priority" } : result;
          },
          async onResponse(res, m) {
            const headers = res?.headers;
            if (headers) {
              const observation = quotaObservation(headers, { subscriptionOnly: codex.has(id) });
              if (observation) {
                sessionQuotaObservations.set(id, observation);
                const observed = observationWindows(observation);
                if (Object.keys(observed).length) sessionWindows.set(id, observed);
                const usage = describeQuota(observation);
                if (usage.length) sessionQuotas.set(id, new Date().toISOString() + " — " + usage.join(", "));
              }
            }
            await opts.onResponse?.(res, m);
          }
        });
      };
      const spec = { ...base, id, name, auth, getModels: () => models, getAllModels: () => all,
        stream: wrap(base.stream), streamSimple: wrap(base.streamSimple) };
      slots.set(id, { id, slot, base: base.name, spec });
      pi.registerProvider(spec);
    }
  }

  const rename = (entry, name) => {
    const next = typeof name === "string" ? name.trim() : "";
    if (!next || entry.spec.name === next) return;
    entry.spec.name = next;
    if (entry.spec.auth?.oauth) entry.spec.auth.oauth = { ...entry.spec.auth.oauth, name: next };
    if (entry.spec.auth?.apiKey) entry.spec.auth.apiKey = { ...entry.spec.auth.apiKey, name: next };
    // Registering the same id again replaces the provider, so no teardown is needed.
    pi.registerProvider(entry.spec);
  };

  const applyIdentity = (entry, token) => {
    const found = identity(token);
    if (found?.email) {
      identities.set(entry.id, found);
      labels.set(entry.id, [found.email, found.plan && "(" + found.plan + ")"].filter(Boolean).join(" "));
    } else {
      identities.delete(entry.id);
      labels.delete(entry.id);
    }
    rename(entry, resolveName(entry));
    return found;
  };

  const syncAccounts = async ctx => {
    const signedIn = [];
    if (!ctx?.modelRegistry) return signedIn;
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
        labels.delete(entry.id);
        pi.unregisterProvider(entry.id);
        continue;
      }
      if (hidden.delete(entry.id)) pi.registerProvider(entry.spec);
      let token;
      try {
        token = await ctx.modelRegistry.getApiKeyForProvider(entry.id);
      } catch {
        token = undefined;
      }
      const found = applyIdentity(entry, token);
      if (found?.email && codex.has(entry.id) && !hidden.has(entry.id)) signedIn.push(entry.id);
    }
    return signedIn;
  };

  const readLive = async (ctx, id) => {
    const sessionQuotas = quotas, sessionQuotaObservations = quotaObservations, sessionWindows = windows;
    // getApiKeyForProvider resolves OAuth access (and refreshes) as well as API keys.
    const token = await ctx.modelRegistry.getApiKeyForProvider(id);
    if (!token) throw new Error("not signed in");
    const entry = slots.get(id);
    if (entry && !hidden.has(id)) applyIdentity(entry, token);
    const reading = await liveQuota(token);
    if (!reading.lines.length) throw new Error("no quota windows");
    const observedAt = new Date().toISOString();
    sessionQuotas.set(id, observedAt + " — " + reading.lines.join(", "));
    const observation = liveUsageObservation(reading, { observedAt });
    if (observation) sessionQuotaObservations.set(id, observation);
    if (Object.keys(reading.windows).length) sessionWindows.set(id, reading.windows);
    if (sessionWindows === windows) publish();
    return reading;
  };

  const metadataMap = () => new Map([...slots.values()].map(entry => {
    const found = identities.get(entry.id);
    return [entry.id, {
      name: entry.spec.name,
      email: found?.email,
      plan: found?.plan,
      hidden: hidden.has(entry.id),
    }];
  }));

  const headroomLine = () => {
    const visibleCodex = [...codex].filter(id => !hidden.has(id));
    const ranked = rankAccountsByHeadroom(visibleCodex, quotaObservations);
    if (ranked.length < 2) return "";
    const best = ranked[0];
    const bestName = slots.get(best.id)?.spec.name || best.id;
    const summary = best.limited
      ? "all observed Codex accounts are at limit"
      : bestName + " (" + best.id + ", max " + best.maxUsed + "% used)";
    return "Most headroom: " + summary;
  };

  pi.on("session_start", async (_event, ctx) => {
    quotas = new Map(); quotaObservations = new Map(); tokens = new Map([...ids].map(id => [id, fresh()])); windows = new Map(); priority.clear();
    ui = ctx?.ui; active = ctx?.model?.provider;
    publish();
    const signedIn = await syncAccounts(ctx);
    // One read at startup (never a poll loop): the footer has a real quota
    // before the first request, and a failed read stays invisible.
    for (const id of signedIn) {
      readLive(ctx, id).catch(() => {});
    }
  });
  pi.on("model_select", (_event, ctx) => {
    ui = ctx?.ui ?? ui; active = ctx?.model?.provider;
    publish();
  });
  pi.on("message_end", (event, ctx) => {
    const total = tokens.get(event.message?.provider);
    const u = event.message?.usage;
    if (ctx?.ui) ui = ctx.ui;
    publish();
    if (!total || !u) return;
    addMessageUsage(total, event.message);
  });

  pi.registerCommand("codex-usage", { description: "Reported subscription quota and API rate limits per account",
    handler: async (args, ctx) => {
      const readings = quotas;
      if (args.trim() === "live") {
        const targets = [...codex].filter(id => !hidden.has(id));
        if (!targets.length) return ctx.ui.notify("No signed-in Codex account to read subscription limits for.", "warning");
        const failures = [];
        await Promise.all(targets.map(async id => {
          try {
            await readLive(ctx, id);
          } catch (error) {
            failures.push(id + ": " + (error?.message || "no reading"));
          }
        }));
        publish();
        if (failures.length) return ctx.ui.notify(failures.join("\n"), "warning");
      } else if (args.trim() === "json") {
        return ctx.ui.notify(JSON.stringify(sessionUsageSnapshot(ids, tokens, quotaObservations, metadataMap()), null, 2), "info");
      } else if (args.trim()) return ctx.ui.notify("Use /codex-usage, /codex-usage live or /codex-usage json.", "warning");
      const k = n => n >= 1000 ? (n / 1000).toFixed(1) + "k" : String(n);
      const lines = [...ids].map(id => {
        const who = id + (labels.get(id) ? " · " + labels.get(id) : "") + (hidden.has(id) ? " (no login)" : "");
        const t = tokens.get(id);
        if (!t.requests) return who + ": no tokens this session · " + (readings.get(id) ?? "quota not reported this session");
        const u = sessionUsageSnapshot([id], tokens, quotaObservations).accounts[0].usage;
        const fmt = n => n === null ? "unknown" : k(n);
        return who + ": " + (u.cachedPromptFraction === null ? "unknown" : Math.round(100 * u.cachedPromptFraction) + "%") + " of prompt cached · " + fmt(u.prompt) + " prompt · "
          + fmt(u.output) + " output (" + fmt(u.reasoning) + " reasoning) · " + t.requests + " requests\n"
          + id + " quota: " + (readings.get(id) ?? "not reported this session");
      });
      const tip = headroomLine();
      if (tip) lines.push(tip);
      ctx.ui.notify(lines.join("\n"), "info");
    }
  });

  pi.registerCommand("codex-accounts", { description: "Refresh and inspect signed-in accounts, display names, duplicates, and headroom",
    handler: async (args, ctx) => {
      const arg = (args ?? "").trim();
      if (arg && arg !== "refresh") {
        return ctx.ui.notify("Use /codex-accounts or /codex-accounts refresh.", "warning");
      }
      await syncAccounts(ctx);
      publish();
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

  pi.registerCommand("codex-fast", { description: "on|off: request priority; higher charges may apply",
    handler: async (args, ctx) => {
      const m = ctx.model;
      if (!ids.has(m?.provider) || !responses.has(m.api) || !["on","off"].includes(args.trim()))
        return ctx.ui.notify("Select an OpenAI Responses model, then /codex-fast on or off.", "warning");
      if (args.trim() === "on") priority.add(m.provider); else priority.delete(m.provider);
      ctx.ui.notify(m.provider + ": " + (priority.has(m.provider) ? "priority requested" : "manual priority off; choose a model without -fast for standard service"), "info");
    }
  });

  pi.registerCommand("codex-name", { description: "Customize or persist provider display names (/codex-name <name>, list, format, reset)",
    handler: async (args, ctx) => {
      const raw = (args ?? "").trim();
      if (!raw) return ctx.ui.notify("Use /codex-name <name>, /codex-name <provider|slot> <name>, /codex-name list, /codex-name format <tpl|reset>, or /codex-name reset.", "warning");
      if (raw === "list") {
        const lines = [...slots.values()].map(entry => {
          const found = identities.get(entry.id);
          const src = runtimeNames.has(entry.id) || lookupMap(configuredNames, entry, found?.email) || lookupMap(persistedNames, entry, found?.email)
            ? "custom" : found?.email ? "email" : "default";
          return entry.id + " → " + entry.spec.name + " (" + src + (hidden.has(entry.id) ? ", hidden" : "") + ")";
        });
        return ctx.ui.notify(lines.join("\n"), "info");
      }
      const parts = raw.split(/\s+/);
      if (parts[0] === "format" && parts.length >= 2) {
        const tpl = raw.slice("format".length).trim();
        if (tpl.toLowerCase() === "reset") {
          runtimeFormat = "";
          persistedFormat = "";
        } else {
          runtimeFormat = tpl;
          persistedFormat = tpl;
        }
        persistState();
        for (const entry of slots.values()) {
          if (!hidden.has(entry.id)) rename(entry, resolveName(entry));
        }
        return ctx.ui.notify(persistedFormat ? "Provider name format set to: " + persistedFormat : "Provider name format reset to default (linked email).", "info");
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
        if (value.toLowerCase() === "reset") {
          runtimeNames.delete(entry.id);
          persistedNames.delete(entry.id);
        } else {
          runtimeNames.set(entry.id, value);
          persistedNames.set(entry.id, value);
        }
        const next = resolveName(entry);
        rename(entry, next);
        updated.push(entry.id + " -> " + entry.spec.name);
      }
      persistState();
      ctx.ui.notify(updated.join("\n"), "info");
    }
  });
}
