import { learningRevision } from "./learning.js";
import { resolvePolicy } from "../core/tuning.js";

// Read-only view of the learned baseline compiled by Pi. Opening a missing or
// older database must never create files, run migrations or throw into a host.
export async function createLearnedReader(path, { revision = learningRevision, now = () => Date.now() } = {}) {
  let DatabaseSync;
  if (path && path !== "off") {
    try {
      ({ DatabaseSync } = await import("node:sqlite"));
    } catch {
      // Hosts without node:sqlite fall back to built-in profile ceilings.
    }
  }
  let db, meta, payload, error = null, nextAttempt = 0;
  const cache = new Map();
  function close() {
    try { db?.close(); } catch {}
    db = meta = payload = undefined;
  }
  function connect() {
    if (db || !path || path === "off" || !DatabaseSync || now() < nextAttempt) return;
    try {
      db = new DatabaseSync(path, { readOnly: true });
      db.exec("PRAGMA busy_timeout = 1000");
      meta = db.prepare("SELECT rowid,version,built,expires FROM learned WHERE scope = ?");
      payload = db.prepare("SELECT payload FROM learned WHERE rowid = ?");
      error = null;
    } catch (e) {
      close();
      error = e?.code || "unavailable";
      nextAttempt = now() + 30_000;
    }
  }
  function snapshot() {
    connect();
    if (!db) return null;
    const result = {};
    let found = false;
    for (const scope of ["archive", "live"]) {
      try {
        const row = meta.get(scope);
        if (!row || row.version !== revision || (row.expires && row.expires <= now())) continue;
        const key = scope + ":" + row.rowid + ":" + row.built + ":" + row.version;
        let value = cache.get(key);
        if (!value) {
          const source = payload.get(row.rowid);
          if (!source) continue;
          value = JSON.parse(source.payload);
          cache.set(key, value);
          while (cache.size > 4) cache.delete(cache.keys().next().value);
        }
        result[scope] = value;
        found = true;
      } catch (e) {
        error = e?.code || "unavailable";
        close();
        nextAttempt = now() + 30_000;
        return found ? result : null;
      }
    }
    return found ? result : null;
  }
  function policy(provider, task) {
    return resolvePolicy(snapshot() ?? {}, provider, task);
  }
  function status() {
    const value = snapshot();
    const archive = value?.archive?.count ?? 0, live = value?.live?.count ?? 0;
    return { connected: !!db, archive: archive > 0, live: live > 0, counts: { archive, live }, error };
  }
  return { policy, snapshot, status, close };
}
