const eligible = new Set(["read", "grep", "find", "ls"]);

// Keep all call/result pairs and the first full copy. Never store file contents
// or arguments beyond this pass. Already-sent results stay in the cache prefix.
export function compactTools(messages, originalIds, baseline, minimum) {
  const calls = new Map(), previous = new Map();
  let changed, characters = 0;
  const byTool = {};
  for (const [index, msg] of messages.entries()) {
    if (msg.role === "assistant" && Array.isArray(msg.content)) {
      for (const call of msg.content) {
        if (call.type === "toolCall" && eligible.has(call.name) && call.id && call.arguments)
          calls.set(call.id, call);
      }
    }
    if (msg.role !== "toolResult" || !eligible.has(msg.toolName) || msg.isError ||
        msg.content?.length !== 1 || msg.content[0].type !== "text") continue;
    const call = calls.get(msg.toolCallId);
    const text = msg.content[0].text;
    if (call?.name !== msg.toolName || typeof text !== "string" || text.length < minimum) continue;
    const key = call.name + ":" + JSON.stringify(call.arguments);
    if (baseline || previous.get(key) !== text || originalIds.has(call.id)) {
      previous.set(key, text);
      originalIds.add(call.id);
      continue;
    }
    const marker = "[Unchanged: identical to the earlier " + call.name + " result with the same arguments.]";
    changed ??= messages.slice();
    changed[index] = { ...msg, content: [{ type: "text", text: marker }] };
    const omitted = text.length - marker.length;
    characters += omitted;
    byTool[call.name] = (byTool[call.name] ?? 0) + omitted;
  }
  return { messages: changed, characters, byTool };
}
