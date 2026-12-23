import { learnPractices } from "../core/practice.js";
import { resolvePolicy, routeRows, toolLimits } from "../core/tuning.js";
import { compareRuns } from "../core/workload.js";

// Archive and rolling observations have different lifetimes. New conversations
// must never trigger a rescan of the imported baseline.
export const learningRevision = 2;
const revision = learningRevision;
const batch = 20;
const key = (provider,task) => JSON.stringify([provider,task]);

function aggregate(rows) {
  return { count: rows.length, ...toolLimits(rows) };
}

function compile(records) {
  const groups = new Map(), providers = new Map(), all = [];
  let count = 0;
  function* collect() {
    for (const record of records) {
      count++;
      const {provider,model,payload} = record;
      const sample = JSON.parse(payload);
      if ((sample.source ?? "pi") === "pi" && sample.task) {
        const row = { ...sample,provider,model };
        const id = key(provider,sample.task);
        const rows = groups.get(id) ?? [];
        rows.push(row);
        groups.set(id,rows);
        const providerRows = providers.get(provider) ?? [];
        providerRows.push(row);
        providers.set(provider,providerRows);
        all.push(row);
      }
      yield record;
    }
  }
  const practices = learnPractices(collect());
  const policies = {};
  for (const [id,rows] of groups) {
    policies[id] = {
      count: rows.length, comparisons: compareRuns(rows),
      ...toolLimits(rows),
      routes: Object.fromEntries(["cost","input","speed","throughput"].map(g => [g,routeRows(rows,g)])),
    };
  }
  return {
    count, practices, policies, global: aggregate(all),
    providers: Object.fromEntries([...providers].map(([provider,rows]) => [provider, aggregate(rows)])),
  };
}

// Only add counters. Keep the two sets of paired comparisons separate:
// never infer a paired turn from two windows, or average their medians.
function mergePractices(a,b) {
  function sum(rows, fields) {
    const groups = new Map();
    for (const row of rows) {
      const id = JSON.stringify(fields.map(f => row[f]));
      const result = groups.get(id);
      if (!result) groups.set(id,{...row});
      else for (const [name,n] of Object.entries(row)) if (typeof n === "number") result[name] += n;
    }
    return [...groups.values()];
  }
  return {
    sources: sum([...a.sources,...b.sources],["source"]),
    failures: sum([...a.failures,...b.failures],["source","kind"]),
    delegation: sum([a.delegation,b.delegation],[])[0],
    evidence: [...a.evidence,...b.evidence.map(r => ({ ...r,window:"recent" }))],
  };
}

export function createLearning(db,days) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS learned (
      scope TEXT PRIMARY KEY, version INTEGER NOT NULL, built INTEGER NOT NULL,
      expires INTEGER, pending INTEGER NOT NULL, payload TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS flow_preferences (name TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TRIGGER IF NOT EXISTS learn_import AFTER INSERT ON archive
      BEGIN DELETE FROM learned; END;
    CREATE TRIGGER IF NOT EXISTS learn_enrich AFTER UPDATE ON archive
      BEGIN DELETE FROM learned; END;
    CREATE TRIGGER IF NOT EXISTS learn_remove AFTER DELETE ON archive
      BEGIN DELETE FROM learned; END;
    CREATE TRIGGER IF NOT EXISTS learn_more AFTER INSERT ON observations WHEN new.kind='sample'
      BEGIN UPDATE learned SET pending=pending+1 WHERE scope='live'; END;
    CREATE TRIGGER IF NOT EXISTS learn_expire AFTER DELETE ON observations WHEN old.kind='sample'
      BEGIN DELETE FROM learned WHERE scope='live'; END;
  `);
  const meta = db.prepare("SELECT rowid,version,built,expires,pending FROM learned WHERE scope=?");
  const read = db.prepare("SELECT payload FROM learned WHERE scope=? AND rowid=? AND built=?");
  const put = db.prepare("INSERT OR REPLACE INTO learned VALUES (?,?,?,?,0,?)");
  const archived = db.prepare("SELECT provider,model,payload FROM archive");
  const recent = db.prepare(`
    SELECT at,provider,model,payload FROM observations AS o
    WHERE kind='sample' AND at>=? AND NOT EXISTS (
      SELECT 1 FROM archive WHERE fingerprint=json_extract(o.payload,'$.fingerprint')
    ) ORDER BY at DESC LIMIT 5000`);
  const memory = new Map();
  const dataVersion = db.prepare("PRAGMA data_version");
  let previous;
  function guard(run,fallback) {
    try { return run(); } catch { return fallback; }
  }
  function status() {
    return guard(() => Object.fromEntries(db.prepare(
      "SELECT scope,built,expires,pending FROM learned").all().map(row => [row.scope,row])), {});
  }
  function get(scope,force) {
    const now = Date.now();
    const version = dataVersion.get().data_version;
    if (previous !== version) memory.clear();
    previous = version;
    const valid = row => row?.version === revision && (!row.expires || row.expires > now) &&
      row.pending < (force ? 1 : batch);
    const hit = row => {
      const saved = memory.get(scope);
      if (saved?.id === row.rowid && saved.built === row.built) return saved.value;
      const source = read.get(scope,row.rowid,row.built);
      if (!source) return;
      const value = JSON.parse(source.payload);
      memory.set(scope,{id:row.rowid,built:row.built,value});
      return value;
    };
    const row = meta.get(scope);
    if (valid(row)) {
      const value = hit(row);
      if (value) return value;
    }
    // Recheck after acquiring the writer: two simultaneous cold starts should
    // share one materialization. No async work or files inside the transaction.
    db.exec("BEGIN IMMEDIATE");
    try {
      const current = meta.get(scope);
      if (valid(current)) {
        const value = hit(current);
        db.exec("COMMIT");
        return value;
      }
      const rows = scope === "live" ? recent.all(now-days) : undefined;
      const expires = rows?.length ? rows.at(-1).at + days : null;
      const value = compile(rows ?? archived.iterate());
      put.run(scope,revision,now,expires,JSON.stringify(value));
      db.exec("COMMIT");
      memory.delete(scope);
      return value;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  function prepare(force=false) {
    const archive = get("archive",false), live = get("live",force);
    return { archive:archive.count, live:live.count, groups:Object.keys(archive.policies).length,
      built:meta.get("archive").built, pending:meta.get("live").pending };
  }
  function policy(provider,task) {
    return guard(() => resolvePolicy({
      archive:get("archive",false), live:get("live",false),
    }, provider, task), undefined);
  }
  return {
    prepare, policy,
    status,
    practices() {
      return guard(() => {
      const archive = get("archive",false), live = get("live",false);
      return live.count ? mergePractices(archive.practices,live.practices) : archive.practices;
      }, { sources: [], evidence: [], failures: [], delegation: { responses: 0, output: 0, calls: 0, errors: 0, observed: 0 } });
    },
    defaultMode(mode) {
      return guard(() => {
      if (mode === "auto" || mode === "off")
        db.prepare("INSERT OR REPLACE INTO flow_preferences VALUES ('mode',?)").run(mode);
      return db.prepare("SELECT value FROM flow_preferences WHERE name='mode'").get()?.value === "auto" ? "auto" : "off";
      }, "off");
    },
  };
}
