import { redactText } from "../../core/redact.js";
import { diagnosticExcerpt, simpleExcerpt } from "../../core/excerpt.js";
import { bashPolicy, codemodePolicy } from "../../core/tuning.js";
import { chooseProfile, profiles, workload } from "../../core/workload.js";
import { homedir } from "node:os";
import { join } from "node:path";
import { createLearnedReader } from "../../storage/learned-reader.js";

const RECALL = "provider_recall";
const bashTool = /^(?:shell|bash|sh|exec_command|shell_command|run_command|run_shell_command)$/i;
const codeTool = /^(?:execute|codemode|code|js)$/i;
const otherTool = /^(?:read|grep|glob|ls|find|webfetch|websearch|call_mcp_tool|mcp__.*)$/i;

function toolKind(name) {
  if (bashTool.test(name)) return "bash";
  if (codeTool.test(name)) return "codemode";
  if (otherTool.test(name) || /^mcp[._:-]/i.test(name)) return "other";
  return "skip";
}
function bucketOf(name, kind) {
  if (kind === "bash" || kind === "codemode") return kind;
  if (/^mcp/i.test(name)) return "mcp";
  return name || "other";
}
function textOf(part) {
  if (!part || part.type !== "tool-result" || part.result?.type !== "text") return undefined;
  return typeof part.result.value === "string" ? part.result.value : undefined;
}
function freshSession() {
  return {
    task: "general", profile: "build", origin: "defaults",
    origins: { bash: "defaults", codemode: "defaults" },
    limits: { bash: null, codemode: null },
    caps: new Map(), budgetCuts: new Map(), duplicates: new Map(), originals: new Map(),
    requests: 0, omitted: 0, compacted: 0, duplicateCount: 0, byTool: {}, last: null,
  };
}
function duplicateMarker(id) {
  return "[… identical to an earlier tool result; full text: " + RECALL + " id=" + id + " …]";
}
function remember(state, id, text) {
  if (!state.originals.has(id)) state.originals.set(id, redactText(text));
}

function requestChars(messages, system) {
  let total = 0;
  const add = text => { if (typeof text === "string") total += text.length; };
  if (typeof system === "string") add(system);
  else if (Array.isArray(system)) for (const part of system) add(part?.text);
  for (const message of Array.isArray(messages) ? messages : []) {
    if (typeof message?.content === "string") { add(message.content); continue; }
    if (!Array.isArray(message?.content)) continue;
    for (const part of message.content) {
      add(part?.text);
      add(part?.result?.value);
      if (part?.input !== undefined) {
        try { total += JSON.stringify(part.input).length; } catch {}
      }
    }
  }
  return total;
}

export function createOptimizer({ policy: policyProvider = () => ({}), contextWindow = 128000 } = {}) {
  const sessions = new Map();
  const session = id => {
    const key = id ?? "default";
    let state = sessions.get(key);
    if (!state) {
      state = freshSession();
      sessions.set(key, state);
    }
    return state;
  };

  function prompt(event) {
    const state = session(event?.sessionID);
    const text = event?.prompt?.text;
    if (typeof text === "string" && text.trim()) state.task = workload(text, state.task);
    return state.task;
  }

  function context(event) {
    if (!Array.isArray(event?.messages)) return null;
    const state = session(event.sessionID);
    const provider = event.model?.providerID ?? "unknown";
    const policy = policyProvider(provider, state.task) ?? {};
    const window = Number.isFinite(contextWindow) && contextWindow > 0 ? contextWindow : 128000;
    const pressure = Math.min(1, requestChars(event.messages, event.system) / 4 / window);
    const profile = chooseProfile("auto", state.task, pressure);
    const bashLimit = policy.limits?.[profile]?.limit ?? bashPolicy([], profile).limit;
    const codemodeLimit = policy.codemodeLimits?.[profile]?.limit ?? codemodePolicy([], profile).limit;
    state.profile = profile;
    state.origin = policy.origin ?? "defaults";
    state.origins = policy.origins ?? {
      bash: state.origin, codemode: policy.codemodeOrigin ?? state.origin,
    };
    state.limits = { bash: bashLimit, codemode: codemodeLimit };
    const contextLimit = profiles[profile].limit;

    const entries = [];
    for (let mi = 0; mi < event.messages.length; mi++) {
      const message = event.messages[mi];
      if (!Array.isArray(message?.content)) continue;
      for (let pi = 0; pi < message.content.length; pi++) {
        const part = message.content[pi];
        const text = textOf(part);
        if (text === undefined) continue;
        const name = typeof part.name === "string" ? part.name : "";
        const kind = toolKind(name);
        const id = typeof part.id === "string" && part.id ? part.id : "result:" + mi + ":" + pi;
        entries.push({ mi, pi, part, id, name, kind, bucket: bucketOf(name, kind), text, display: text });
      }
    }

    // Per-result ceilings are fixed on first sight. Task changes later in the
    // session therefore never re-cut an older cached result.
    for (const entry of entries) {
      if (entry.kind !== "bash" && entry.kind !== "codemode") continue;
      let limit = state.caps.get(entry.id);
      if (limit === undefined) {
        limit = entry.kind === "bash" ? state.limits.bash : state.limits.codemode;
        if (!Number.isFinite(limit)) limit = Infinity;
        state.caps.set(entry.id, limit);
      }
      if (!Number.isFinite(limit) || !(entry.text.length > limit + 200)) continue;
      const source = redactText(entry.text);
      remember(state, entry.id, source);
      const excerpt = diagnosticExcerpt(source, entry.id, limit, RECALL);
      if (excerpt.length < entry.text.length) entry.display = excerpt;
    }

    for (const entry of entries) {
      if (entry.kind === "bash" || entry.kind === "codemode" || entry.kind === "skip") continue;
      const keep = state.budgetCuts.get(entry.id);
      if (keep === undefined) continue;
      const source = state.originals.get(entry.id) ?? redactText(entry.text);
      remember(state, entry.id, source);
      const excerpt = simpleExcerpt(source, entry.id, keep, RECALL);
      if (excerpt.length < entry.text.length) entry.display = excerpt;
    }

    let total = entries.reduce((sum, entry) => sum + entry.display.length, 0);
    const eligible = entries.filter(entry => entry.kind !== "skip" && entry.kind !== "bash" &&
      entry.kind !== "codemode" && !state.budgetCuts.has(entry.id) &&
      entry.display === entry.text && entry.text.length >= 1400);
    if (total > contextLimit) {
      let remaining = total;
      for (const entry of eligible.slice(0, -2)) {
        if (remaining <= contextLimit * 0.8) break;
        const keep = Math.min(1200, Math.round(entry.text.length * 0.25));
        if (keep + 200 >= entry.text.length) continue;
        const source = redactText(entry.text);
        const excerpt = simpleExcerpt(source, entry.id, keep, RECALL);
        if (excerpt.length >= entry.display.length) continue;
        remember(state, entry.id, source);
        state.budgetCuts.set(entry.id, keep);
        remaining -= entry.display.length - excerpt.length;
        entry.display = excerpt;
      }
    }

    const byId = new Map(entries.map(entry => [entry.id, entry]));
    for (const entry of entries) {
      if (!state.duplicates.has(entry.id)) continue;
      const first = state.duplicates.get(entry.id);
      if (!byId.has(first)) {
        state.duplicates.delete(entry.id);
        continue;
      }
      remember(state, entry.id, redactText(entry.text));
      const marker = duplicateMarker(entry.id);
      if (marker.length < entry.text.length) entry.display = marker;
    }
    const seen = new Map();
    for (const entry of entries) {
      if (entry.kind === "skip" || state.duplicates.has(entry.id) ||
          entry.display !== entry.text || entry.text.length < 600) continue;
      const first = seen.get(entry.text);
      if (!first) {
        seen.set(entry.text, entry);
        continue;
      }
      state.duplicates.set(entry.id, first.id);
      remember(state, entry.id, redactText(entry.text));
      const marker = duplicateMarker(entry.id);
      if (marker.length < entry.text.length) entry.display = marker;
    }

    let out;
    for (const entry of entries) {
      if (entry.display === entry.text) continue;
      out ??= event.messages.slice();
      const message = out[entry.mi] ?? event.messages[entry.mi];
      const content = message.content.slice();
      content[entry.pi] = { ...entry.part, result: { ...entry.part.result, value: entry.display } };
      out[entry.mi] = { ...message, content };
    }
    if (out) event.messages = out;

    let omitted = 0, compacted = 0, duplicateCount = 0;
    const byTool = {};
    for (const entry of entries) {
      if (entry.display === entry.text) continue;
      const saved = entry.text.length - entry.display.length;
      omitted += saved;
      compacted++;
      byTool[entry.bucket] = (byTool[entry.bucket] ?? 0) + saved;
      if (state.duplicates.has(entry.id)) duplicateCount++;
    }
    state.requests++;
    state.omitted += omitted;
    state.compacted += compacted;
    state.duplicateCount += duplicateCount;
    for (const [name, size] of Object.entries(byTool)) state.byTool[name] = (state.byTool[name] ?? 0) + size;
    state.last = { omitted, compacted, duplicates: duplicateCount, byTool };
    return state.last;
  }

  function recall(sessionID, input = {}) {
    const state = sessions.get(sessionID ?? "default");
    const id = typeof input.id === "string" ? input.id : String(input.id ?? "");
    const source = state?.originals.get(id);
    if (!source) return { content: "Result unavailable in this session." };
    let offset = Number.isSafeInteger(input.offset) && input.offset >= 0 ? input.offset : 0;
    const length = Number.isSafeInteger(input.length) ? Math.max(1, Math.min(12000, input.length)) : 4000;
    const query = typeof input.query === "string" ? input.query : "";
    if (query) {
      const found = source.indexOf(query, offset);
      if (found < 0) return { content: "No further match." };
      offset = Math.max(offset, found - Math.min(300, Math.floor(length / 4)));
    }
    const text = source.slice(offset, offset + length);
    if (!text) return { content: "No further content." };
    const next = offset + text.length;
    return { content: text + (next < source.length ? "\n[Next offset: " + next + "]" : "") };
  }

  function read(sessionID) {
    const state = sessions.get(sessionID ?? "default");
    if (!state) return {
      task: "general", profile: chooseProfile("auto", "general", 0), origin: "defaults",
      origins: { bash: "defaults", codemode: "defaults" }, limits: null,
      requests: 0, omittedCharacters: 0, compacted: 0, duplicates: 0, byTool: {}, last: null,
    };
    return {
      task: state.task, profile: state.profile, origin: state.origin, origins: state.origins,
      limits: state.limits, requests: state.requests, omittedCharacters: state.omitted,
      compacted: state.compacted, duplicates: state.duplicateCount, byTool: state.byTool, last: state.last,
    };
  }

  function record(event) {
    if (event?.type === "session.deleted") sessions.delete(event.data?.sessionID ?? "default");
  }

  return { prompt, context, recall, read, record, forget(sessionID) { sessions.delete(sessionID ?? "default"); } };
}

export async function registerOptimizer(ctx, options = {}) {
  const dbPath = options.dbPath ?? process.env.OPENAI_PI_DB ??
    join(homedir(), ".pi/agent/openai-pi/history.sqlite");
  const reader = options.reader ?? await createLearnedReader(dbPath);
  const policy = options.policy ?? ((provider, task) => reader.policy(provider, task));
  const optimizer = createOptimizer({ policy });
  await ctx.session.hook("prompt", event => { optimizer.prompt(event); });
  await ctx.session.hook("context", event => { optimizer.context(event); });
  await ctx.tool.transform(editor => {
    editor.add({
      name: RECALL,
      description: "Retrieve an omitted tool result from this OpenCode session by ID. Offset is a zero-based character index.",
      input: { type: "object", properties: {
        id: { type: "string" },
        query: { type: "string", description: "Literal text to locate at or after offset" },
        offset: { type: "integer", minimum: 0 },
        length: { type: "integer", minimum: 1, maximum: 12000 },
      }, required: ["id"], additionalProperties: false },
      async execute(input, { sessionID }) {
        return optimizer.recall(sessionID, input);
      },
    });
  });
  return {
    ...optimizer,
    reader,
    read(sessionID) {
      return { ...optimizer.read(sessionID), learned: reader.status?.() ?? null };
    },
  };
}
