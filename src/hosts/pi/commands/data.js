import { importPiSessions } from "../flow/import.js";
import { langfuseRoute } from "../langfuse-mcp.js";
import { lstatSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { openHistory } from "../../../storage/history.js";
import { destination, exportFields, sendComparison } from "../../../storage/langfuse.js";
import { insights } from "../../../core/insights.js";

// A user-level opt-out must also work in launchers that do not inherit shell variables.
export function piHistoryPath(home, configured) {
  if (configured === "off") return "off";
  const dir = join(home, ".pi/agent/openai-pi");
  try {
    lstatSync(join(dir, "history.off"));
    return "off";
  } catch (error) {
    // Only a missing marker is permission to use the normal path.
    if (error.code !== "ENOENT") return "off";
  }
  return configured || join(dir, "history.sqlite");
}

export function registerData(pi) {
  const env = process.env;
  let path;
  let db, error, cloud, last, generation = 0;
  function disconnect() {
    cloud?.controller.abort();
    cloud = undefined;
  }
  function close() {
    generation++;
    disconnect();
    db?.close();
    db = last = error = undefined;
  }
  async function start(ctx) {
    close();
    path = piHistoryPath(homedir(), env.OPENAI_PI_DB);
    if (!ctx?.sessionManager || path === "off") return;
    const version = generation;
    try {
      const store = await openHistory(path);
      if (version === generation) db = store;
      else store.close();
    } catch { error = "SQLite unavailable; using memory."; }
  }
  pi.on("session_shutdown", close);
  function save(operation) {
    if (!db) return;
    try { operation(db); } catch { error = "Could not write local measurements."; }
  }
  function decision(result) {
    last = exportFields(result);
    save(store => store.decision(result));
    if (!cloud) return;
    const current = cloud;
    current.status = "sending";
    sendComparison(last, current.url, env, current.controller.signal).then(
      () => { current.status = "HTTP accepted"; },
      () => { current.status = "export failed"; },
    );
  }
  pi.registerCommand("provider-data", {
    description: "Local history and optional Langfuse export",
    async handler(args, ctx) {
      const mode = args.trim();
      const notify = text => ctx.ui.notify(text, "info");
      if (mode === "mcp") return notify(langfuseRoute(pi).status);
      if (mode === "archive clear confirm") {
        if (!db) return notify("Local storage is off.");
        db.clearArchive();
        return notify("Imported observations cleared.");
      }
      const input = /^(scan|import|replay)(?:\s+(.+))?$/.exec(mode);
      if (input) {
        if (!db) return notify("SQLite is required to scan, import or replay sessions.");
        const apply = input[1] === "import";
        const replay = input[1] === "replay";
        const root = input[2]?.replace(/^"(.*)"$/, "$1");
        try {
          const stats = await importPiSessions(root, db, apply, count => ctx.ui.setStatus?.("flow-import", count + " sessions"), replay);
          if (replay) {
            const lines = Object.entries(stats.replay).map(([name,bucket]) => name + " · " +
              bucket.shortened + "/" + bucket.eligible + " shortened · " + bucket.omitted + "/" + bucket.before +
              " characters (" + Math.round(100 * bucket.omitted / (bucket.before || 1)) + "%)");
            return notify(["Bash replay · " + stats.files + " files · successful single-text results", ...lines,
              "Repeated session entries excluded. Uses current limits; no model, token or billing simulation."].join("\n"));
          }
          const tools = Object.entries(stats.tools).sort((a,b) => b[1] - a[1]).slice(0,5);
          return notify([
            (apply ? "Imported" : "Preview") + " · " + stats.files + " files · " + stats.responses + " responses · " + stats.timed + " with timing",
            stats.databases + " trajectory databases · " + stats.unreadable + " unreadable databases",
            "Responses by agent: " + Object.entries(stats.sources).map(([name,n]) => name + " " + n).join(" · "),
            stats.sessions + " Pi session IDs · " + stats.duplicateEntries + " repeated entries · " + stats.ignored + " unrecognized or empty files",
            stats.prompt + " reported input and cache counters · " + stats.cached + " cached · " + stats.output + " output",
            "Reported/estimated total $" + stats.costs.toFixed(3) + " · skipped " + stats.skipped + " · malformed " + stats.malformed,
            "Tool characters scanned: " + tools.map(([k,v]) => k + " " + v).join(" · "),
            apply ? "Use /flow history and /flow outcomes. Overlaps can fill in missing measurements." : "Nothing saved. Use /provider-data import with the same path to save measurements.",
            apply ? (() => { try { const info = db.prepare(true); return "Baseline ready · " + info.archive + " archived · " + info.groups + " groups · /flow default auto for new sessions."; } catch { return "Baseline pending; the next prompt retries."; } })() : "",
          ].join("\n"));
        } catch (e) {
          return notify("Could not finish import: " + (e.code || "unreadable session") + ". Completed rows are deduplicated on retry.");
        } finally { ctx.ui.setStatus?.("flow-import", undefined); }
      }
      if (mode === "prepare") {
        if (!db) return notify("Local storage is off.");
        let info;
        try { info = db.prepare(true); } catch { return notify("Could not prepare the learned baseline; the next prompt retries."); }
        return notify("Learned baseline · " + info.archive + " archived · " + info.groups +
          " Pi provider/task groups · built " + new Date(info.built).toISOString() +
          " · " + info.live + " recent · " + info.pending + " pending");
      }
      if (mode === "history") {
        const models = db?.summary() ?? [];
        return notify(JSON.stringify({ models, findings: insights(models) }, null, 2));
      }
      if (mode === "clear confirm") {
        if (!db) return notify("Local storage is off.");
        db.clear();
        last = undefined;
        return notify("Local database rows removed. Session counters remain in memory.");
      }
      if (mode === "preview") {
        const result = db?.recent(ctx.model?.provider ?? "", ctx.model?.id ?? "").at(-1);
        const fields = last ?? (result && exportFields(result));
        return notify(JSON.stringify({
          endpoint: destination(env) ?? "not configured",
          span: "provider-loop.comparison", envelope: "Random trace/span IDs and current timestamp",
          fields: fields ?? "No comparison yet. Decision, omitted characters, threshold, before/after token counts and timing only.",
        }, null, 2));
      }
      if (mode === "langfuse on") {
        const url = destination(env);
        if (!url) return notify("Set LANGFUSE_BASE_URL, LANGFUSE_PUBLIC_KEY and LANGFUSE_SECRET_KEY in Pi's environment.");
        disconnect();
        cloud = { url, controller: new AbortController(), status: "new comparisons only" };
      } else if (mode === "langfuse off") disconnect();
      else if (mode && mode !== "status") return notify("Use /provider-data status, prepare, mcp, scan [path], import [path], replay [path], history, preview, langfuse on|off or clear confirm.");
      const learned = db?.status().archive;
      notify((error ?? (db ? "SQLite · " + path + " · 30 days · " + db.archiveCount() + " archived · " +
        (learned ? "baseline " + new Date(learned.built).toISOString().slice(0,16) + " · " + learned.pending + " new" : "baseline not prepared") : "Memory only")) +
        "\nLangfuse export: " + (cloud ? cloud.url + " · " + cloud.status : "off"));
    },
  });
  return {
    defaultMode: mode => db?.defaultMode(mode),
    policy: (provider,task) => db?.policy(provider,task),
    practices: () => db?.practices() ?? { sources: [], evidence: [] },
    samples: (provider, task) => db?.samples(provider, task) ?? [],
    start, decision, sample: row => save(store => store.sample(row)),
    recent: (provider, model) => db?.recent(provider, model) ?? [],
  };
}
