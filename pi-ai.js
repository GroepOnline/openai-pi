import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const PROVIDERS = ["openai", "openai-codex"];

// Pi's extension alias map only covers pi-ai's bare entrypoints, not its
// provider modules. Load those from the release Pi is running, so the
// extension shares Pi's files and cannot drift behind a Pi upgrade.
function releaseDir() {
  const root = process.env.PI_MANAGED_INSTALL_ROOT ?? join(homedir(), ".pi/agent/install");
  const version = readFileSync(join(root, "current-version"), "utf8").trim();
  if (!/^[0-9]+\.[0-9]+\.[0-9]+/.test(version)) throw new Error("unreadable Pi current-version");
  return join(root, "releases", version, "node_modules/@earendil-works/pi-ai/dist/providers");
}

async function importProviders() {
  let dir = null;
  try {
    dir = releaseDir();
  } catch (error) {
    if (process.env.PI_MANAGED_INSTALL_ROOT !== undefined) throw error;
    // Outside an explicitly managed install, use the declared peer dependency.
  }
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
  let openai, codex;
  try {
    [openai, codex] = await importProviders();
  } catch (error) {
    throw new Error("openai-pi: cannot load @earendil-works/pi-ai providers (" + error.message +
      "). Run inside Pi, or npm ci for a standalone checkout.");
  }
  return [openai.openaiProvider, codex.openaiCodexProvider];
}
