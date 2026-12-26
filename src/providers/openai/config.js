import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export function accountNames(value = "personal,work") {
  const names = value.split(",").map(s => s.trim()).filter(Boolean);
  if (names.length > 12 || names.some(n => !/^[a-z][a-z0-9]{0,19}$/.test(n) || n === "codex")) {
    throw new Error("OPENAI_PI_ACCOUNTS: use up to 12 short lowercase names (not 'codex').");
  }
  return [...new Set(names)];
}

export function loadConfig(configPath) {
  if (!configPath) return { names: {}, format: "" };
  try {
    const parsed = JSON.parse(readFileSync(configPath, "utf8"));
    const names = parsed?.names && typeof parsed.names === "object" && !Array.isArray(parsed.names) ? parsed.names : {};
    const format = typeof parsed?.format === "string" ? parsed.format.trim() : "";
    const pools = parsed?.pools;
    return pools && typeof pools === "object" && !Array.isArray(pools)
      ? { names, format, pools } : { names, format };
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
      ...(config.pools && { pools: config.pools }),
    };
    writeFileSync(tmp, JSON.stringify(payload, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
    renameSync(tmp, configPath);
    return true;
  } catch {
    return false;
  }
}

export function defaultConfigPath() {
  return process.env.OPENAI_PI_CONFIG || join(homedir(), ".pi/agent/openai-pi.json");
}
