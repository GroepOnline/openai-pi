import { redact, redactText } from "../core/redact.js";
import { createLearning } from "./learning.js";
import { createHash } from "node:crypto";
import { mkdirSync, chmodSync } from "node:fs";
import { dirname } from "node:path";
import { createPerformanceReport } from "../core/performance.js";

const days = 30 * 86400_000;

export async function openHistory(path) {
  const { DatabaseSync } = await import("node:sqlite");
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path);
  chmodSync(path, 0o600);
  db.exec(`
    PRAGMA busy_timeout = 2000;
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS observations (
      id INTEGER PRIMARY KEY, at INTEGER NOT NULL, kind TEXT NOT NULL,
      provider TEXT NOT NULL, model TEXT, payload TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS observations_time ON observations(at);
    CREATE TABLE IF NOT EXISTS archive (
      fingerprint TEXT PRIMARY KEY, at INTEGER NOT NULL, provider TEXT NOT NULL, model TEXT, payload TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS archive_time ON archive(at);
    CREATE INDEX IF NOT EXISTS archive_by_task ON archive(provider, json_extract(payload,'$.task'), at);
    CREATE INDEX IF NOT EXISTS live_by_task ON observations(provider, json_extract(payload,'$.task'), at) WHERE kind='sample';
    CREATE INDEX IF NOT EXISTS archive_workload ON archive(json_extract(payload,'$.task'),at);

  `);
  const prune = db.prepare("DELETE FROM observations WHERE at < ?");
  const insert = db.prepare("INSERT INTO observations(at, kind, provider, model, payload) VALUES(?, ?, ?, ?, ?)");
  prune.run(Date.now() - days);

  const learning = createLearning(db,days);
  db.exec("PRAGMA user_version = 4");
  const storeArchive = db.prepare("INSERT OR IGNORE INTO archive VALUES (?, ?, ?, ?, ?)");
  // A transcript can have labels missing from a snapshot, and a snapshot
  // can have results missing from a transcript. Do not count either twice.
  const enrich = db.prepare(`
    UPDATE archive SET payload=json_patch(payload,?), model=coalesce(?,model)
    WHERE fingerprint=?
  `);
  const existing = db.prepare("SELECT model,payload FROM archive WHERE fingerprint=?");
  const seen = db.prepare("SELECT 1 FROM archive WHERE fingerprint=?");
  function sample({ source = "pi", sourceID, turn, tools, outcomes, delegated, trajectory, provider, model, usage, stopReason, durationMs, headersMs, firstTextMs, task, profile, omitted, toolSizes, bashSizes, codemodeSizes, costUSD, timestamp }, mode = "live") {
    if (!usage || typeof provider !== "string") return;
    if (redactText(provider) !== provider || redactText(model) !== model) return;
    const counters = {};
    for (const key of ["input", "cacheRead", "cacheWrite", "output", "reasoning"]) {
      if (Number.isSafeInteger(usage[key]) && usage[key] >= 0) counters[key] = usage[key];
    }
    if (!Object.keys(counters).length) return;
    const outcome = ["aborted", "error"].includes(stopReason) ? stopReason : "ok";
    const at = Number.isSafeInteger(timestamp) && timestamp > 0 ? timestamp : Date.now();
    const fingerprint = createHash("sha256").update(JSON.stringify(sourceID ? [source, sourceID] : [at, provider, model, counters])).digest("hex");
    // Only the event identity is used. Do not fingerprint the user text.
    const turnKey = turn ? createHash("sha256").update(JSON.stringify([source, turn])).digest("hex").slice(0,24) : undefined;
    const payload = JSON.stringify({ turnKey, usage: counters, stopReason: outcome, durationMs, headersMs,
      firstTextMs, source, tools, outcomes, delegated, trajectory, task, profile, omitted, toolSizes, bashSizes, codemodeSizes, costUSD, fingerprint });
    if (mode === "preview") return seen.get(fingerprint) ? undefined : fingerprint;
    if (mode === "archive") {
      if (storeArchive.run(fingerprint, at, provider, model, payload).changes) return true;
      if (!trajectory && !outcomes && source !== "antigravity") return false;
      const old = existing.get(fingerprint);
      const saved = JSON.parse(old.payload);
      const patch = {};
      if (trajectory && !saved.trajectory) patch.trajectory = true;
      if (delegated && !saved.delegated) patch.delegated = true;
      if (outcomes?.length > (saved.outcomes?.length ?? 0)) patch.outcomes = outcomes;
      if (!trajectory && saved.trajectory && turnKey && saved.task === "general" && task !== "general") {
        Object.assign(patch,{ task, turnKey });
      }
      const label = old.model === "unknown" && model !== "unknown" ? model : null;
      if (label || Object.keys(patch).length) enrich.run(JSON.stringify(patch),label,fingerprint);
      return false;
    }
    insert.run(at, "sample", provider, typeof model === "string" ? model : null, payload);
  }
  // Commit bounded batches synchronously, never hold the writer while awaiting
  // the next file or a slow Drive mount.
  function archiveBatch(rows) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const added = rows.map(row => sample(row, "archive"));
      db.exec("COMMIT");
      return added;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  function decision(result) {
    const safe = redact(result);
    insert.run(Date.now(), "decision", safe.measured.provider, safe.measured.model, JSON.stringify(safe));
  }
  function recent(provider, model) {
    const rows = db.prepare("SELECT payload FROM observations WHERE kind='decision' AND provider=? AND model=? AND at>=? ORDER BY id DESC LIMIT 5")
      .all(provider, model, Date.now() - days);
    return rows.reverse().map(row => JSON.parse(row.payload));
  }
  function samples(provider = null, task = null) {
    const filter = (provider == null ? "" : " AND provider=?") +
      (task == null ? "" : " AND json_extract(payload,'$.task')=?");
    const args = [provider,task].filter(v => v != null);
    const rows = db.prepare(`
      SELECT at, provider, model, payload, 0 AS source FROM observations
        WHERE kind='sample' AND at>=?${filter}
      UNION ALL SELECT at, provider, model, payload, 1 AS source FROM archive WHERE 1=1${filter}
      ORDER BY at DESC, source LIMIT 5000
    `).all(Date.now() - days, ...args, ...args);
    const unique = new Set(), result = [];
    for (const row of rows) {
      const sample = JSON.parse(row.payload);
      if (sample.fingerprint && unique.has(sample.fingerprint)) continue;
      if (sample.fingerprint) unique.add(sample.fingerprint);
      delete sample.fingerprint;
      result.push({ provider: row.provider, model: row.model, timestamp: row.at, ...sample });
    }
    return result;
  }
  function summary() {
    const report = createPerformanceReport();
    for (const sample of samples()) report.record(sample);
    return report.snapshot();
  }
  return {
    sample, decision, recent, summary, samples, archiveBatch, ...learning,
    archiveCount: () => db.prepare("SELECT count(*) AS n FROM archive").get().n,
    clearArchive() { db.exec("DELETE FROM archive"); },
    clear() { db.exec("DELETE FROM observations; DELETE FROM archive"); },
    close: () => db.close(),
  };
}
