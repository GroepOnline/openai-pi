import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const PROVIDERS = ["openai", "openai-codex"];

// Pi's extension alias map only covers pi-ai's bare entrypoints, not its provider
// modules. Load those from the release Pi is running, so the extension shares
// Pi's files and cannot drift behind a Pi upgrade.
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

function importProviders(dir) {
  return Promise.all(PROVIDERS.map(name => {
    if (dir && !existsSync(join(dir, name + ".js"))) {
      throw new Error("openai-pi: " + dir + " has no " + name + ".js; reinstall Pi");
    }
    return dir
      ? import(pathToFileURL(join(dir, name + ".js")).href)
      : import("@earendil-works/pi-ai/providers/" + name);
  }));
}

/** Provider factories for the running Pi release, in PROVIDERS order. */
export async function providers() {
  const [openai, codex] = await importProviders(releaseDir());
  return [openai.openaiProvider, codex.openaiCodexProvider];
}
