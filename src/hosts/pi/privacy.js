import { redact } from "../../core/redact.js";

export function registerPrivacy(pi) {
  let counts = {};
  function clean(value, stage) {
    const next = redact(value);
    if (next !== value) counts[stage] = (counts[stage] ?? 0) + 1;
    return next;
  }
  pi.on("input", event => {
    const text = clean(event.text,"input");
    if (text !== event.text) return { action: "transform", text, images: event.images };
  });
  pi.on("tool_result", event => {
    const fields = { content:event.content, details:event.details, structuredContent:event.structuredContent };
    const result = clean(fields,"tools");
    if (result !== fields) return result;
  });
  pi.registerCommand("provider-privacy", {
    description: "Inspect automatic secret masking without exposing matches",
    handler(_args,ctx) {
      ctx.ui.notify("Secret masking on · changed events this session: " +
        ["input","tools","messages","context","requests"].map(k => k + " " + (counts[k] ?? 0)).join(" · ") +
        "\nIncludes recall and Flow off. Pattern-based; no scanning of binary attachments or transport headers.","info");
    },
  });
  return {
    clean,
    reset() { counts = {}; },
    finalize(message) {
      // Do not change tool execution by replacing an assistant tool call's
      // arguments. Replayed calls are filtered in the outbound context instead.
      if (!message) return;
      if (message.role === "assistant" && Array.isArray(message.content)) {
        let changed = false;
        const content = message.content.map(part => {
          if (part.type !== "text") return part;
          const safe = clean(part,"messages");
          if (safe !== part) changed = true;
          return safe;
        });
        const errorMessage = clean(message.errorMessage,"messages");
        if (changed || errorMessage !== message.errorMessage) return { message: { ...message, content, errorMessage } };
        return;
      }
      if (message.role !== "toolResult" && message.role !== "user") return;
      const safe = clean(message,"messages");
      if (safe !== message) return { message: safe };
    },
  };
}
