import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const PROVIDERS = ["openai", "openai-codex"];

// Prefer an explicitly managed release. Standalone Pi binaries expose the
// providers/all alias but no individual provider modules or node_modules.
function releaseDir() {
  const explicit = process.env.PI_MANAGED_INSTALL_ROOT;
  const root = explicit || join(homedir(), ".pi/agent/install");
  const versionFile = join(root, "current-version");
  // Only a checkout without a managed install may use the peer dependency.
  if (!explicit && !existsSync(versionFile)) return null;
  let version;
  try {
    version = readFileSync(versionFile, "utf8").trim();
  } catch {
    throw new Error("openai-pi: no readable Pi current-version in " + root);
  }
  if (!/^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(version)) {
    throw new Error("openai-pi: unreadable Pi current-version in " + root);
  }
  return join(root, "releases", version, "node_modules/@earendil-works/pi-ai/dist/providers");
}

export async function providers(native) {
  const dir = releaseDir();
  if (!dir) {
    const factory = native ?? (await import("@earendil-works/pi-ai/providers/all")).builtinProviders;
    const all = factory();
    return PROVIDERS.map(id => {
      const base = all.find(p => p.id === id);
      if (!base) throw new Error("openai-pi: missing built-in provider " + id);
      return () => base;
    });
  }
  const [openai,codex] = await Promise.all(PROVIDERS.map(name => {
    const file = join(dir,name + ".js");
    if (!existsSync(file)) throw new Error("openai-pi: " + dir + " has no " + name + ".js; reinstall Pi");
    return import(pathToFileURL(file).href);
  }));
  return [openai.openaiProvider, codex.openaiCodexProvider];
}
