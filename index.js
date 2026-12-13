import { providers } from "./pi-ai.js";
import { emptyUsage, addMessageUsage, quotaObservation, liveUsageObservation, sessionUsageSnapshot } from "./usage.js";

export function percentages(headers) {
  return ["primary", "secondary"].flatMap(window => {
    const raw = headers["x-codex-" + window + "-used-percent"];
    if (typeof raw !== "string" || !/^\d+(\.\d+)?$/.test(raw) || Number(raw) > 100) return [];
    return [window + ": " + Number(raw) + "% used"];
  });
}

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

function windowSize(seconds) {
  if (typeof seconds !== "number" || seconds <= 0) return undefined;
  if (seconds % 86400 === 0) return seconds / 86400 + "d";
  if (seconds % 3600 === 0) return seconds / 3600 + "h";
  return Math.round(seconds / 60) + "m";
}

export function resetLabel(seconds) {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds <= 0) return undefined;
  const days = Math.floor(seconds / 86400), hours = Math.floor(seconds % 86400 / 3600), minutes = Math.floor(seconds % 3600 / 60);
  if (days) return "resets in " + days + "d" + (hours ? " " + hours + "h" : "");
  if (hours) return "resets in " + hours + "h" + (minutes ? " " + minutes + "m" : "");
  return "resets in " + minutes + "m";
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
    const reset = resetLabel(window.reset_after_seconds ?? (window.reset_at && window.reset_at - Date.now() / 1000));
    windows[name] = { percent, size };
    return [[name + ": " + percent + "% used", size && "of " + size, reset].filter(Boolean).join(", ")];
  });
  if (limit?.limit_reached) {
    lines.unshift("limit reached" + (body?.rate_limit_reached_type ? ": " + body.rate_limit_reached_type : ""));
  }
  return { lines, windows, limitReached: Boolean(limit?.limit_reached), limitReachedType: body?.rate_limit_reached_type };
}

// The app-server itself reads these names off every response (x-codex-<window>-…),
// so the footer can carry real window sizes without a network read.
function headerWindowSize(headers, name) {
  const raw = headers["x-codex-" + name + "-window-minutes"];
  if (typeof raw !== "string" || !/^\d{1,6}$/.test(raw)) return undefined;
  const minutes = Number(raw);
  return minutes > 0 ? windowSize(minutes * 60) : undefined;
}

/** Percentages and window sizes from the response headers of a request that already ran. */
export function headerWindows(headers) {
  const windows = {};
  for (const name of ["primary", "secondary"]) {
    const raw = headers["x-codex-" + name + "-used-percent"];
    if (typeof raw !== "string" || !/^\d+(\.\d+)?$/.test(raw) || Number(raw) > 100) continue;
    windows[name] = { percent: Number(raw), size: headerWindowSize(headers, name) };
  }
  return windows;
}

/** Credits and a reached limit, which only the response headers report. */
export function headerCredits(headers) {
  const parts = [];
  const reached = headers["x-codex-rate-limit-reached-type"];
  if (typeof reached === "string" && reached) parts.push("limit reached: " + reached);
  const unlimited = headers["x-codex-credits-unlimited"] === "true";
  const balance = headers["x-codex-credits-balance"];
  if (unlimited) parts.push("credits unlimited");
  else if (typeof balance === "string" && /^\d{1,16}$/.test(balance)) parts.push("credits left: " + balance);
  else if (headers["x-codex-credits-has-credits"] === "false") parts.push("no credits");
  return parts;
}

/** Compact form for a Pi footer status. Plain text: Wishcraft renders extension statuses verbatim. */
export function footerText(windows) {
  return ["primary", "secondary"].flatMap(name => {
    const window = windows?.[name];
    if (!window || typeof window.percent !== "number") return [];
    // shortcut: Codex windows are the 5h primary and 7d secondary ones; a live
    // reading replaces these labels with the sizes the API itself reports.
    return [(window.size ?? (name === "primary" ? "5h" : "7d")) + " " + window.percent + "%"];
  }).join(" · ");
}

const responses = new Set(["openai-responses", "openai-codex-responses"]);

function accountNames(value = "personal,work") {
  const names = value.split(",").map(s => s.trim()).filter(Boolean);
  if (names.length > 12 || names.some(n => !/^[a-z][a-z0-9]{0,19}$/.test(n) || n === "codex")) {
    throw new Error("OPENAI_PI_ACCOUNTS: use up to 12 short lowercase names (not 'codex').");
  }
  return [...new Set(names)];
}

export default async function activate(pi) {
  return registerAccounts(pi, await providers(), process.env.OPENAI_PI_ACCOUNTS);
}

export function registerAccounts(pi, factories, accounts) {
  const ids = new Set(), codex = new Set(), priority = new Set(), slots = new Map(), labels = new Map();
  const hidden = new Set();
  let quotas = new Map(), quotaObservations = new Map(), tokens = new Map(), windows = new Map(), ui, active;
  const fresh = emptyUsage;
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
  const names = accountNames(accounts);
  for (const factory of factories) {
    const base = factory();
    for (const slot of [null, ...names]) {
      const id = slot ? base.id + "-" + slot : base.id;
      const name = slot ? base.name + " (" + slot + ")" : base.name;
      ids.add(id);
      tokens.set(id, fresh());
      if (base.id === "openai-codex") codex.add(id);
      // OpenAI caches every prompt prefix automatically for a few minutes; without a
      // declared lifetime Pi never warms an OpenAI entry. Conservative end of the published range.
      const chat = base.getModels().map(m => ({ ...m, provider: id, promptCache: m.promptCache ?? { short: 300 } }));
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
      else if (slot && auth.oauth) auth.oauth = { ...auth.oauth, name };
      if (slot && auth.apiKey) {
        const original = auth.apiKey;
        // A named slot must not silently use the native OPENAI_API_KEY.
        auth.apiKey = { ...original, name, resolve: args => args.credential?.key ? original.resolve(args) : undefined };
      }
      const wrap = stream => (model, context, opts = {}) => {
        const original = aliases.get(model.id);
        const wire = original ? { ...model, id: original.id, name: original.name } : model;
        const fast = responses.has(wire.api) && (Boolean(original) || priority.has(id));
        const sessionQuotas = quotas, sessionQuotaObservations = quotaObservations;
        return stream(wire, context, {
          ...opts, ...(fast && { serviceTier: "priority" }),
          async onPayload(payload, m) {
            const result = await opts.onPayload?.(payload, m) ?? payload;
            return fast ? { ...result, service_tier: "priority" } : result;
          },
          async onResponse(res, m) {
            const usage = percentages(res.headers);
            const observation = quotaObservation(res.headers, { subscriptionOnly: codex.has(id) });
            if (observation) sessionQuotaObservations.set(id, observation);
            const observed = headerWindows(res.headers);
            if (Object.keys(observed).length) windows.set(id, observed);
            const extra = headerCredits(res.headers);
            if (extra.length) usage.push(...extra);
            if (!codex.has(id)) {
              for (const key of ["requests", "tokens"]) {
                const remaining = res.headers["x-ratelimit-remaining-" + key];
                if (typeof remaining === "string" && /^\d{1,16}$/.test(remaining)) usage.push(key + " remaining: " + remaining);
              }
            }
            if (usage.length) sessionQuotas.set(id, new Date().toISOString() + " — " + usage.join(", "));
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
    if (entry.spec.name === name) return;
    entry.spec.name = name;
    // Registering the same id again replaces the provider, so no teardown is needed.
    pi.registerProvider(entry.spec);
  };
  pi.on("session_start", async (_event, ctx) => {
    quotas = new Map(); quotaObservations = new Map(); tokens = new Map([...ids].map(id => [id, fresh()])); windows = new Map(); priority.clear();
    ui = ctx?.ui; active = ctx?.model?.provider;
    publish();
    if (!ctx?.modelRegistry) return;
    const signedIn = [];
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
      const found = identity(token);
      if (!found?.email) continue;
      labels.set(entry.id, [found.email, found.plan && "(" + found.plan + ")"].filter(Boolean).join(" "));
      if (entry.slot) rename(entry, entry.base + " (" + entry.slot + " · " + found.email + ")");
      if (codex.has(entry.id) && !hidden.has(entry.id)) signedIn.push(entry.id);
    }
    // One read at startup (never a poll loop): the footer has a real quota
    // before the first request, and a failed read stays invisible.
    for (const id of signedIn) {
      readLive(ctx, id).catch(() => {});
    }
  });
  const readLive = async (ctx, id) => {
    // getApiKeyForProvider resolves OAuth access (and refreshes) as well as API keys.
    const token = await ctx.modelRegistry.getApiKeyForProvider(id);
    if (!token) throw new Error("not signed in");
    const reading = await liveQuota(token);
    if (!reading.lines.length) throw new Error("no quota windows");
    const observedAt = new Date().toISOString();
    quotas.set(id, observedAt + " — " + reading.lines.join(", "));
    const observation = liveUsageObservation(reading, { observedAt });
    if (observation) quotaObservations.set(id, observation);
    if (Object.keys(reading.windows).length) windows.set(id, reading.windows);
    publish();
    return reading;
  };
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
        return ctx.ui.notify(JSON.stringify(sessionUsageSnapshot(ids, tokens, quotaObservations), null, 2), "info");
      } else if (args.trim()) return ctx.ui.notify("Use /codex-usage, /codex-usage live or /codex-usage json.", "warning");
      const k = n => n >= 1000 ? (n / 1000).toFixed(1) + "k" : String(n);
      ctx.ui.notify([...ids].map(id => {
        const who = id + (labels.get(id) ? " · " + labels.get(id) : "") + (hidden.has(id) ? " (no login)" : "");
        const t = tokens.get(id);
        if (!t.requests) return who + ": no tokens this session · " + (readings.get(id) ?? "quota not reported this session");
        const u = sessionUsageSnapshot([id], tokens, quotaObservations).accounts[0].usage;
        const fmt = n => n === null ? "unknown" : k(n);
        return who + ": " + (u.cachedPromptFraction === null ? "unknown" : Math.round(100 * u.cachedPromptFraction) + "%") + " of prompt cached · " + fmt(u.prompt) + " prompt · "
          + fmt(u.output) + " output (" + fmt(u.reasoning) + " reasoning) · " + t.requests + " requests\n"
          + id + " quota: " + (readings.get(id) ?? "not reported this session");
      }).join("\n"), "info");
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
}
