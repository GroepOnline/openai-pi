import { workload } from "../../../core/workload.js";

// Keep the formats separate until counters are disjoint. File paths and tool
// arguments never become measurements. One reader is used per JSONL member.
function tool(name) {
  const key = typeof name === "string" ? name.toLowerCase() : "";
  if (/^(exec|js|codemode)$/.test(key)) return "code";
  if (/^(spawn_agent|invoke_subagent|swarm|send_message|wait|followup_task|list_agents)$/.test(key)) return "agent";
  if (/^(bash|exec_command|shell|shell_command|run_command|run_shell_command)$/.test(key)) return "shell";
  if (/^(read|read_file|view_file|view_file_outline)$/.test(key)) return "read";
  if (/^(grep|glob|find|ls|list_dir|grep_search|find_by_name|search|search_files)$/.test(key)) return "search";
  if (/^(edit|write|multiedit|edit_file|write_file|replace_file_content|multi_replace_file_content|apply_patch|write_to_file)$/.test(key)) return "edit";
  if (/^(call_mcp_tool|mcp__.*)$/.test(key)) return "mcp";
  return "other";
}

export function sequence(names) {
  return names.map(tool).filter(Boolean).slice(0,64);
}

export function trajectoryID(date,index,input,cacheRead,output) {
  return JSON.stringify([date,index,input,cacheRead,output]);
}

// A batch has no unambiguous successor. Keep its outcomes in the totals only.
export function recordOutcome(row, previous, kind, failed) {
  const prior = previous?.outcomes;
  const afterError = previous?.tools?.length === 1 && row.tools.length === 1 &&
    prior?.length === 1 && prior[0].kind === kind && kind !== "other" ? prior[0].failed : undefined;
  (row.outcomes ??= []).push({ kind, failed, afterError });
}

export function detect(entry) {
  if (entry?.type === "session" && typeof entry.id === "string" &&
      typeof entry.timestamp === "string" && entry.version >= 1) return "pi";
  if (entry?.type === "session_meta" && (entry.payload?.id || entry.payload?.session_id)) return "codex";
  if (Number.isInteger(entry?.step_index) && entry.created_at && entry.source) return "antigravity";
  if (entry?.sessionId && (entry.uuid || entry.type === "queue-operation" || entry.type === "file-history-snapshot" ||
      entry.operation || entry.type === "last-prompt")) return "claude";
}

const text = content => typeof content === "string" ? content :
  Array.isArray(content) ? content.find(c => c?.type === "text")?.text : undefined;
const safeModel = model => typeof model === "string" && /^[\w./:@+-]{1,140}$/.test(model) ? model : "unknown";

export function transcript(source, first) {
  const rows = new Map(), fallback = new Map();
  let task = "general", model, turn, calls = [], legacyCalls = [];
  function user(content, identity) {
    const prompt = text(content);
    if (typeof prompt === "string" && prompt.trim()) {
      task = workload(prompt,task);
      turn = identity;
    }
  }
  function add(map, id, timestamp, name, usage, tools) {
    const at = Date.parse(timestamp);
    if (!id || !Number.isSafeInteger(at) || !Number.isSafeInteger(usage.output)) return;
    const prior = map.get(id);
    map.set(id, { source, task, turn, profile: "imported", provider: "agent:" + source,
      model: safeModel(name), timestamp: at, usage, tools: [...(prior?.tools ?? []), ...tools].slice(0,64),
      sourceID: id });
  }
  function codexUsage(u) {
    const cacheRead = u.cached_input_tokens ?? 0;
    const cacheWrite = u.cache_write_input_tokens ?? 0;
    return { input: u.input_tokens - cacheRead - cacheWrite, cacheRead, cacheWrite,
      output: u.output_tokens, reasoning: u.reasoning_output_tokens };
  }
  const session = first.payload?.session_id ?? first.payload?.id ?? first.sessionId;
  function accept(e) {
    if (source === "claude") {
      const m = e.message;
      if (e.type === "user") user(m?.content,e.uuid ?? e.timestamp);
      if (e.type !== "assistant" || !m?.usage || !m.id || e.isApiErrorMessage || m.model === "<synthetic>") return;
      const u = m.usage;
      const names = Array.isArray(m.content) ? m.content.filter(p => p?.type === "tool_use").map(p => p.name) : [];
      // Claude may split one message across several transcript entries.
      add(rows,m.id,e.timestamp,m.model,{ input: u.input_tokens, cacheRead: u.cache_read_input_tokens,
        cacheWrite: u.cache_creation_input_tokens, output: u.output_tokens },sequence(names));
    } else if (source === "antigravity") {
      if (e.type === "USER_INPUT") user(e.content,e.created_at);
      if (e.type !== "PLANNER_RESPONSE" || !Number.isInteger(e.step_index) || e.error) return;
      // The short and full transcripts share timestamps, steps and token counters.
      const id = trajectoryID(e.created_at,e.step_index,e.input_tokens,e.cache_read_tokens,e.output_tokens);
      add(rows,id,e.created_at,e.model,{ input: e.input_tokens, cacheRead: e.cache_read_tokens,
        output: e.output_tokens },sequence(Array.isArray(e.tool_calls) ? e.tool_calls.map(c => c?.name) : []));
    } else {
      const p = e.payload ?? {};
      if (e.type === "turn_context") {
        model = p.model;
        turn = p.turn_id ?? turn;
      }
      if (e.type === "event_msg" && p.type === "user_message") user(p.message,p.turn_id ?? e.timestamp);
      if (e.type === "response_item" && p.type === "message" && p.role === "user" && Array.isArray(p.content)) {
        const prompt = p.content.find(c => c?.type === "input_text" || c?.type === "text")?.text;
        if (typeof prompt === "string" && !prompt.startsWith("<")) user(prompt,e.timestamp);
      }
      if (e.type === "response_item" && ["function_call","custom_tool_call"].includes(p.type)) {
        calls.push(p.name);
        legacyCalls.push(p.name);
      }
      // Prefer per-response records. Older rollouts only have usage snapshots;
      // repeated cumulative totals do not represent additional requests.
      if (e.type === "token_usage_record" && p.usage) {
        const id = p.response_id ?? JSON.stringify([session,p.thread_token_usage?.total_tokens ?? e.ordinal]);
        add(rows,id,e.timestamp,p.model ?? model,codexUsage(p.usage),sequence(calls));
        calls = [];
      } else if (e.type === "event_msg" && p.type === "token_count" && p.info?.last_token_usage) {
        const id = JSON.stringify([session,p.info.total_token_usage?.total_tokens ?? e.timestamp]);
        if (!fallback.has(id)) {
          add(fallback,id,e.timestamp,model,codexUsage(p.info.last_token_usage),sequence(legacyCalls));
          legacyCalls = [];
        }
      }
    }
  }
  return { accept, finish: () => (rows.size ? rows : fallback).values() };
}
