import { loadConfig, saveConfig } from "../../providers/openai/config.js";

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

export function createNaming(pi, options, identities) {
  const runtimeNames = new Map();
  const configPath = typeof options?.configPath === "string" && options.configPath.trim() ? options.configPath.trim() : null;
  const persisted = loadConfig(configPath);
  const pools = persisted.pools ?? {};
  const persistedNames = parseProviderNames(persisted.names);
  const configuredNames = parseProviderNames(options?.providerNames);
  const envFormat = typeof options?.providerNameFormat === "string" ? options.providerNameFormat.trim() : "";
  let runtimeFormat = "";
  let persistedFormat = persisted.format;

  const persistState = () => {
    if (!configPath) return false;
    const namesObj = Object.fromEntries(persistedNames.entries());
    return saveConfig(configPath, { names: namesObj, format: persistedFormat, pools: Object.keys(pools).length ? pools : undefined });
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

  const rename = (entry, name) => {
    const next = typeof name === "string" ? name.trim() : "";
    if (!next || entry.spec.name === next) return;
    entry.spec.name = next;
    if (entry.spec.auth?.oauth) entry.spec.auth.oauth = { ...entry.spec.auth.oauth, name: next };
    if (entry.spec.auth?.apiKey) entry.spec.auth.apiKey = { ...entry.spec.auth.apiKey, name: next };
    // Registering the same id again replaces the provider, so no teardown is needed.
    pi.registerProvider(entry.spec);
  };

  function source(entry) {
    const email = identities.get(entry.id)?.email;
    if (runtimeNames.has(entry.id) || lookupMap(configuredNames, entry, email) || lookupMap(persistedNames, entry, email)) return "custom";
    return email ? "email" : "default";
  }

  function setFormat(template) {
    runtimeFormat = persistedFormat = template;
    persistState();
  }

  function setName(entry, value) {
    if (value.toLowerCase() === "reset") {
      runtimeNames.delete(entry.id);
      persistedNames.delete(entry.id);
    } else {
      runtimeNames.set(entry.id, value);
      persistedNames.set(entry.id, value);
    }
    if (entry.spec) rename(entry, resolveName(entry));
  }

  function label(id) {
    return runtimeNames.get(id) ?? configuredNames.get(id) ?? persistedNames.get(id) ?? id;
  }

  return { resolveName, rename, source, setFormat, setName, persistState, label, pools };
}
