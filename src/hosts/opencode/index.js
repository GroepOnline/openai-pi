import { redact } from "../../core/redact.js";
import { registerPrivacy } from "./privacy.js";
import { registerOptimizer } from "./optimizer.js";
import { Plugin } from "@opencode/plugin";
import { createSessionReports, types } from "./reports.js";

export default Plugin.define({
  id: "provider-performance",
  async setup(ctx) {
    await registerPrivacy(ctx);
    const optimizer = await registerOptimizer(ctx);
    const reports = createSessionReports();
    const controller = new AbortController();
    const signal = controller.signal;
    await ctx.tool.transform(editor => {
      editor.add({
        name: "provider_performance",
        description: "Inspect this session's measured token usage, cache reuse, context optimization and historical workload settings.",
        input: { type: "object", properties: {}, additionalProperties: false },
        async execute(_input, { sessionID }) {
          const report = reports.read(sessionID);
          return { content: JSON.stringify(redact({ ...report, optimization: optimizer.read(sessionID) })) };
        },
      });
    });
    async function listen() {
      for await (const event of ctx.event.subscribe({ types, signal })) {
        reports.record(event);
        optimizer.record(event);
      }
    }
    void listen().catch(() => {
      if (!signal.aborted) reports.disconnected = true;
    });
    return () => controller.abort();
  },
});
