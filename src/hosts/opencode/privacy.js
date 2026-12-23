import { redact, redactText } from "../../core/redact.js";

// OpenCode provides mutable request drafts. Only touch model-facing fields;
// stored metadata, routing, authentication, and actual tool inputs stay intact.
export async function registerPrivacy(ctx) {
  await ctx.session.hook("prompt", ({prompt}) => {
    // Mention offsets refer to the unmodified text. The model hooks still
    // filter these prompts after OpenCode resolves their references.
    if (prompt.files?.length || prompt.agents?.length || prompt.skills?.length) return;
    prompt.text = redactText(prompt.text);
  });
  for (const kind of ["context","generate","title","compaction"]) {
    await ctx.session.hook(kind, event => {
      for (const field of ["messages","system"]) {
        const value = event[field];
        if (Array.isArray(value)) {
          event[field] = value.map(part => {
            const {metadata,native,...body} = part;
            const safe = redact(body);
            if (safe === body) return part;
            return { ...safe, ...(metadata === undefined ? {} : { metadata }), ...(native === undefined ? {} : { native }) };
          });
        } else if (typeof value === "string") {
          event[field] = redactText(value);
        }
      }
      if (event.tools && typeof event.tools === "object") event.tools = redact(event.tools);
    });
  }
  await ctx.tool.hook("execute.after", event => {
    if (event.status === "completed") event.result = redact(event.result);
    else if (typeof event.error?.message === "string") {
      const message = redactText(event.error.message);
      if (message !== event.error.message) event.error = { ...event.error, message };
    }
  });
}
