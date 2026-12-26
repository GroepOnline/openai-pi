import { lstat } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { sequence, recordOutcome, trajectoryID } from "./formats.js";

// Observed Antigravity export layout. Only descend into known length-delimited
// fields. Unknown wire variants or truncated steps must not become measurements.
function* fields(bytes) {
  let pos = 0;
  function number() {
    let value = 0;
    for (let scale = 1; pos < bytes.length && scale <= 2 ** 63; scale *= 128) {
      const b = bytes[pos++];
      value += (b & 127) * scale;
      if (b < 128) return value;
    }
    throw new Error("Invalid varint");
  }
  if (!(bytes instanceof Uint8Array)) throw new Error("Missing field");
  while (pos < bytes.length) {
    const tag = number(), key = Math.floor(tag / 8), wire = tag % 8;
    if (!key || key > 536870911) throw new Error("Invalid field");
    if (wire === 0) yield [key, number()];
    else {
      const length = wire === 2 ? number() : wire === 1 ? 8 : wire === 5 ? 4 : -1;
      if (length < 0 || pos + length > bytes.length) throw new Error("Invalid length");
      if (wire === 2) yield [key, bytes.subarray(pos,pos + length)];
      pos += length;
    }
  }
}
function field(bytes, key) {
  for (const [k,v] of fields(bytes)) if (k === key) return v;
}
const decode = new TextDecoder();
function label(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length > 512) throw new Error("Invalid tool");
  return decode.decode(bytes);
}

function planner(step, cascade, turn, delegated) {
  const second = field(field(step.metadata,1),1);
  const counters = field(step.metadata,9);
  const input = field(counters,2), output = field(counters,3), cacheRead = field(counters,5) ?? 0;
  if (![second,input,output,cacheRead].every(n => Number.isSafeInteger(n) && n >= 0) || !second)
    throw new Error("Invalid measurement");
  const timestamp = second * 1000;
  const date = new Date(timestamp).toISOString().replace(".000Z","Z");
  const calls = new Map();
  for (const [k,v] of fields(field(step.body,20))) {
    if (k !== 7) continue;
    calls.set(label(field(v,1)), label(field(v,2)));
  }
  const row = { source: "antigravity", provider: "agent:antigravity", model: "unknown",
    sourceID: trajectoryID(date,step.idx,input,cacheRead,output), timestamp,
    usage: { input, output, cacheRead }, task: "general", profile: "imported",
    turn: turn == null ? undefined : [cascade,turn], tools: sequence([...calls.values()]),
    trajectory: true, delegated: delegated || undefined };
  return { row, calls };
}

// Exported snapshots only. immutable avoids creating -wal/-shm sidecars even
// for a read-only connection. Never ignore a pending write-ahead log.
export async function readTrajectory(file, children) {
  for (const suffix of ["-wal","-journal"]) {
    try { if ((await lstat(file + suffix)).size) return; }
    catch (e) { if (e.code !== "ENOENT") throw e; }
  }
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(pathToFileURL(file).href + "?immutable=1&mode=ro", { readOnly: true });
  try {
    db.exec("PRAGMA trusted_schema=OFF; PRAGMA query_only=ON");
    const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name IN ('trajectory_meta','steps')").all();
    if (tables.length !== 2) return;
    const cascade = db.prepare("SELECT cascade_id FROM trajectory_meta LIMIT 1").get()?.cascade_id;
    if (typeof cascade !== "string" || !/^[a-f0-9-]{36}$/i.test(cascade)) return;
    const rows = [];
    let turn, active, previous, malformed = 0;
    for (const step of db.prepare(`
      SELECT idx, step_type AS kind, status, metadata,
        CASE WHEN step_type=15 AND length(step_payload)<=16777216 THEN step_payload END AS body
      FROM steps WHERE step_type IN (14,15,132) AND step_format=0 ORDER BY idx
    `).iterate()) {
      try {
        if (step.kind === 14) {
          turn = step.idx;
          active = previous = undefined;
        } else if (step.kind === 15) {
          previous = active?.row;
          active = undefined;
          if (step.status !== 3) continue;
          active = planner(step,cascade,turn,children.has(cascade));
          rows.push(active.row);
        } else if (active && (step.status === 3 || step.status === 7)) {
          const call = field(step.metadata,4);
          const id = label(field(call,1));
          if (active.calls.get(id) !== label(field(call,2))) continue;
          const [kind] = sequence([active.calls.get(id)]);
          active.calls.delete(id);
          recordOutcome(active.row,previous,kind,step.status === 7);
        }
      } catch { malformed++; }
    }
    return { rows, malformed };
  } finally { db.close(); }
}
