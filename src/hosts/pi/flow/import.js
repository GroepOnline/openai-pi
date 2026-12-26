import { readTrajectory } from "./trajectory.js";
import { detect, sequence, transcript, recordOutcome } from "./formats.js";
import { sessionLines, sessionSources } from "./sources.js";
import { bashExcerpt } from "./bash.js";
import { chooseProfile, workload } from "../../../core/workload.js";

export function toolBucket(name) {
  if (["read", "write", "edit", "grep", "find", "ls", "bash", "codemode"].includes(name)) return name;
  return name?.startsWith("mcp__") ? "mcp" : "other";
}

export async function importPiSessions(path, store, apply, progress, replay = false) {
  const sessionIDs = new Set();
  const entries = new Set(), responseKeys = new Map();
  const stats = { databases: 0, unreadable: 0, sources: {}, files: 0, sessions: 0, ignored: 0, duplicateEntries: 0, responses: 0, skipped: 0, malformed: 0, timed: 0,
    prompt: 0, cached: 0, output: 0, costs: 0, tools: {} };
  const previewed = new Set();
  const batch = [];
  function flush() {
    if (!batch.length) return;
    const added = apply ? store.archiveBatch(batch) : batch.map(row => store.sample(row, "preview"));
    for (const [i, row] of batch.entries()) {
      const key = added[i];
      if (!key || (!apply && previewed.has(key))) { stats.skipped++; continue; }
      if (!apply) previewed.add(key);
      stats.responses++;
      const agent = row.source ?? "pi";
      stats.sources[agent] = (stats.sources[agent] ?? 0) + 1;
      if (row.durationMs) stats.timed++;
      const u = row.usage;
      for (const field of ["input", "cacheRead", "cacheWrite"]) if (Number.isSafeInteger(u[field])) stats.prompt += u[field];
      if (Number.isSafeInteger(u.cacheRead)) stats.cached += u.cacheRead;
      if (Number.isSafeInteger(u.output)) stats.output += u.output;
      if (row.costUSD > 0) stats.costs += row.costUSD;
    }
    batch.length = 0;
  }
  const limits = new Map();
  if (replay) stats.replay = Object.fromEntries(["auto","lean","build","deep"].map(profile =>
    [profile, { eligible: 0, shortened: 0, before: 0, omitted: 0 }]));
  function simulate(task, provider, m) {
    if (m.toolName !== "bash" || m.isError || !m.toolCallId || m.content?.length !== 1 ||
        m.content[0]?.type !== "text" || typeof m.content[0].text !== "string") return;
    const key = JSON.stringify([provider,task]);
    if (!limits.has(key)) {
      const learned = store.policy(provider,task);
      limits.set(key,Object.fromEntries(["lean","build","deep"].map(p => [p,learned.limits[p].limit])));
    }
    const text = m.content[0].text;
    for (const [mode, bucket] of Object.entries(stats.replay)) {
      const profile = chooseProfile(mode,task,0);
      const size = bashExcerpt(text,m.toolCallId,limits.get(key)[profile]).length;
      bucket.eligible++;
      bucket.before += text.length;
      if (size < text.length) bucket.shortened++;
      bucket.omitted += text.length - size;
    }
  }
  function queue(row) {
    batch.push(row);
    if (batch.length >= 250) flush();
  }
  for await (const { input, zipped, file, children } of sessionSources(path)) {
    if (file) {
      if (replay) continue;
      let snapshot;
      try { snapshot = await readTrajectory(file,children); }
      catch { stats.unreadable++; continue; }
      if (!snapshot) { stats.ignored++; continue; }
      stats.databases++;
      stats.malformed += snapshot.malformed;
      for (const row of snapshot.rows) queue(row);
      stats.files++;
      if (stats.files % 10 === 0) progress?.(stats.files);
      continue;
    }
    const responses = [];
    let sessionID, external, first = true;
    // The append order can interleave branches. Each entry inherits its parent.
    const branches = new Map();
    let active = { task: "general", toolSizes: {}, bashSizes: [], codemodeSizes: [] };
    for await (const line of sessionLines(input,zipped)) {
      let entry;
      try { entry = JSON.parse(line); } catch {
        if (first) break;
        stats.malformed++;
        continue;
      }
      if (first) {
        const source = detect(entry);
        if (!source && (zipped || entry?.type !== "message")) break;
        first = false;
        if (source && source !== "pi") {
          if (replay) { first = true; break; }
          external = transcript(source,entry);
        }
        if (source === "pi") {
          sessionID = entry.id;
          sessionIDs.add(sessionID);
        }
      }
      if (!entry || typeof entry !== "object") { stats.malformed++; continue; }
      if (external) { external.accept(entry); continue; }
      active = branches.get(entry.parentId) ?? (entry.parentId === null
        ? { task: "general", toolSizes: {}, bashSizes: [], codemodeSizes: [] } : active);
      if (entry.id) branches.set(entry.id, active);
      if (entry.type !== "message" || !entry.message) continue;
      // Reconstruct ancestors even for repeats: a newer copy may have a new tail.
      const key = sessionID && entry.id && JSON.stringify([sessionID,entry.id]);
      const duplicate = key && entries.has(key);
      if (duplicate) stats.duplicateEntries++;
      else if (key) entries.add(key);
      let { task, turn, toolSizes, bashSizes, codemodeSizes } = active;
      const m = entry.message;
      if (m.role === "user") {
        const prompt = typeof m.content === "string" ? m.content : m.content?.find?.(item => item?.type === "text")?.text;
        task = workload(typeof prompt === "string" ? prompt : "", task);
        active = { task, turn: sessionID && entry.id ? [sessionID,entry.id] : entry.timestamp, toolSizes: {}, bashSizes: [], codemodeSizes: [] };
      } else if (m.role === "toolResult") {
        if (replay && !duplicate) simulate(task,active.provider,m);
        const bucket = toolBucket(typeof m.toolName === "string" ? m.toolName : "");
        toolSizes = { ...toolSizes };
        const length = Array.isArray(m.content) ? m.content.reduce((n,part) => n + (part?.text?.length ?? 0), 0) : 0;
        toolSizes[bucket] = (toolSizes[bucket] ?? 0) + length;
        if (bucket === "bash" && !m.isError && length) bashSizes = [...bashSizes, length];
        if (bucket === "codemode" && !m.isError && length) codemodeSizes = [...codemodeSizes, length];
        if (active.row && typeof m.isError === "boolean" && active.pending?.has(m.toolCallId)) {
          const [kind] = sequence([m.toolName]);
          recordOutcome(active.row,active.previous,kind,m.isError);
          active.pending.delete(m.toolCallId);
        }
        active = { ...active, toolSizes, bashSizes, codemodeSizes };
        if (!duplicate) stats.tools[bucket] = (stats.tools[bucket] ?? 0) + length;
      } else if (m.role === "assistant") {
        const timestamp = Number.isSafeInteger(m.timestamp) ? m.timestamp : Date.parse(entry.timestamp);
        const u = m.usage;
        const previous = active.row;
        active = { task, turn, toolSizes: {}, bashSizes: [], codemodeSizes: [], provider: typeof m.provider === "string" ? m.provider : null };
        if (entry.id) branches.set(entry.id, active);
        if (replay) continue;
        if (!u || !Number.isSafeInteger(timestamp) || timestamp <= 0 || typeof m.provider !== "string" || typeof m.model !== "string") {
          stats.skipped++;
          continue;
        }
        const durationMs = Number.isFinite(m.durationMs) && m.durationMs > 0 ? m.durationMs : undefined;
        const costUSD = Number.isFinite(u.cost?.total) ? u.cost.total : undefined;
        const tools = sequence(Array.isArray(m.content) ? m.content.filter(p => p?.type === "toolCall").map(p => p.name) : []);
        active.row = { source: "pi", turn, tools, provider: m.provider, model: m.model, usage: u, timestamp, durationMs,
          stopReason: m.stopReason, costUSD, toolSizes, bashSizes, codemodeSizes, task, profile: "imported" };
        // A newer copy may contain the missing result, but conflicting versions
        // of a Pi entry must never add a second response.
        if (key) {
          const identity = JSON.stringify([timestamp,m.provider,m.model,u.input,u.output,u.cacheRead,u.cacheWrite,u.reasoning]);
          if (duplicate && responseKeys.has(key) && responseKeys.get(key) !== identity) {
            active.row = undefined;
            continue;
          }
          responseKeys.set(key,identity);
        }
        active.previous = previous;
        active.pending = new Set(Array.isArray(m.content) ? m.content.filter(p => p?.type === "toolCall" && p.id).map(p => p.id) : []);
        responses.push(active.row);
      }
      if (entry.id) branches.set(entry.id, active);
    }
    if (first) { stats.ignored++; continue; }
    for (const row of external ? external.finish() : responses) queue(row);
    stats.files++;
    if (stats.files % 10 === 0) progress?.(stats.files);
  }
  flush();
  stats.sessions = sessionIDs.size;
  return stats;
}
