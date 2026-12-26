import { redactText } from "../../../core/redact.js";
import { diagnosticExcerpt } from "../../../core/excerpt.js";

const compactable = new Set(["read", "grep", "ls", "find", "bash", "codemode"]);
const capped = new Set(["bash", "codemode"]);
const textOf = msg => msg.content?.length === 1 && msg.content[0].type === "text" ? msg.content[0].text : undefined;

// Prefer keeping recent evidence and avoiding churn in older compacted prefixes.
// A shortened result is a view: the original remains in Pi's session branch.
export function createContextPlanner() {
  const cuts = new Map();
  const caps = new Map();
  function plan(messages, limit, recallEnabled, toolLimits = {}) {
    const limits = typeof toolLimits === "number" ? { bash: toolLimits } : toolLimits ?? {};
    const results = [];
    const sizes = new Map();
    let total = 0, remaining = 0, byRole = { user: 0, assistant: 0, system: 0 };
    for (const [index, msg] of messages.entries()) {
      if (msg.role !== "toolResult") {
        if (Object.hasOwn(byRole, msg.role)) {
          byRole[msg.role] += typeof msg.content === "string" ? msg.content.length
            : Array.isArray(msg.content) ? msg.content.reduce((n, part) => n + (part.text?.length ?? 0), 0) : 0;
        }
        continue;
      }
      const text = textOf(msg);
      if (!text) continue;
      total += text.length;
      sizes.set(msg.toolName, (sizes.get(msg.toolName) ?? 0) + text.length);
      if (!msg.isError && msg.toolCallId && (compactable.has(msg.toolName) || msg.toolName?.startsWith("mcp__"))) {
        results.push({ msg, text, index });
      }
    }
    let changed, omitted = 0, compacted = 0;
    const byTool = {};
    function replace({ msg, index, text }, keep) {
      if (text.length <= keep + 200) return;
      const head = Math.round(keep * 0.6);
      const tail = keep - head;
      const marker = "\n[… " + (text.length - keep) + " characters omitted; flow_recall id=" + msg.toolCallId + " …]\n";
      const excerpt = text.slice(0, head) + marker + text.slice(-tail);
      changed ??= messages.slice();
      changed[index] = { ...msg, content: [{ type: "text", text: excerpt }] };
      const saved = text.length - excerpt.length;
      omitted += saved;
      compacted++;
      const bucket = compactable.has(msg.toolName) ? msg.toolName : "mcp";
      byTool[bucket] = (byTool[bucket] ?? 0) + saved;
    }
    function capResult(item, excerpt) {
      const { msg, index, text } = item;
      changed ??= messages.slice();
      changed[index] = { ...msg, content: [{ type: "text", text: excerpt }] };
      const saved = text.length - excerpt.length;
      omitted += saved;
      compacted++;
      byTool[msg.toolName] = (byTool[msg.toolName] ?? 0) + saved;
    }
    // Per-result caps are fixed on first sight, so a later profile change cannot
    // re-cut a result that is already part of the cached prefix. Turning Flow off
    // restores the full results in the request view.
    for (const item of results) {
      const { msg, text } = item;
      if (!recallEnabled || !capped.has(msg.toolName)) continue;
      const id = msg.toolCallId;
      if (!caps.has(id)) {
        const limit = limits[msg.toolName];
        caps.set(id, { tool: msg.toolName, limit: Number.isFinite(limit) ? limit : Infinity });
      }
      const cap = caps.get(id).limit;
      if (!Number.isFinite(cap) || !(text.length > cap + 200)) continue;
      const excerpt = diagnosticExcerpt(text, id, cap, "flow_recall");
      if (excerpt.length >= text.length) continue;
      capResult(item, excerpt);
    }
    if (recallEnabled && Number.isFinite(limit)) {
      for (const item of results) {
        if (capped.has(item.msg.toolName)) continue;
        const keep = cuts.get(item.msg.toolCallId);
        if (keep) replace(item, keep);
      }
      remaining = total - omitted;
      if (remaining > limit) {
        for (const item of results.slice(0,-2)) {
          if (remaining <= limit * 0.8) break;
          if (capped.has(item.msg.toolName) || cuts.has(item.msg.toolCallId) || item.text.length < 1400) continue;
          const keep = Math.min(1200, Math.round(item.text.length * 0.25));
          cuts.set(item.msg.toolCallId, keep);
          replace(item, keep);
          remaining = total - omitted;
        }
      }
    }
    return { messages: changed, omitted, byTool, stats: {
      total, retained: total - omitted, compacted, byRole,
      largest: [...sizes].sort((a,b) => b[1] - a[1]).slice(0,6),
    } };
  }
  return { plan, reset() { cuts.clear(); caps.clear(); } };
}

export function registerRecall(pi) {
  pi.registerTool?.({
    name: "flow_recall", label: "Recall an excerpt", defaultActive: false,
    description: "Retrieve an omitted tool result from this Pi branch by ID. Offset is a zero-based character index.",
    parameters: { type: "object", properties: {
      id: { type: "string" }, query: { type: "string", description: "Literal text to locate at or after offset" }, offset: { type: "integer", minimum: 0 },
      length: { type: "integer", minimum: 1, maximum: 12000 },
    }, required: ["id"], additionalProperties: false },
    async execute(_callId, { id, query, offset = 0, length = 4000 }, _signal, _update, ctx) {
      const entry = ctx.sessionManager.getBranch().findLast(item => item.type === "message" &&
        item.message.role === "toolResult" && item.message.toolCallId === id);
      const source = entry && redactText(textOf(entry.message));
      if (!source) throw new Error("Result unavailable on this branch.");
      if (query) {
        const found = source.indexOf(query, offset);
        if (found < 0) return { content: [{ type: "text", text: "No further match." }], details: {} };
        offset = Math.max(offset, found - Math.min(300, Math.floor(length / 4)));
      }
      const text = source.slice(offset, offset + length);
      const next = offset + text.length;
      return { content: [{ type: "text", text: text + (next < source.length ? "\n[Next offset: " + next + "]" : "") }],
        details: { offset, total: source.length } };
    },
  });
}
