import { langfuseAdvice } from "../langfuse-mcp.js";
import { graph, createLoop } from "../../../core/loop.js";
import { compactTools } from "../tool-context.js";

function metrics(row) {
  const round = value => value == null ? null : Math.round(value * 10) / 10;
  return {
    prompt: row.usage.prompt, cached: row.usage.cacheRead, output: row.usage.output,
    headersMs: round(row.meanHeadersMs), firstTextMs: round(row.meanFirstTextMs),
    outputTokensPerSecond: round(row.outputTokensPerSecond),
  };
}

function summary(row) {
  const m = metrics(row);
  return (m.cached ?? "?") + "/" + (m.prompt ?? "?") + " cached · " +
    (m.headersMs ?? "?") + " ms headers · " + (m.firstTextMs ?? "?") + " ms first text · " +
    (m.outputTokensPerSecond ?? "?") + " tok/s";
}

export function registerLoop(pi, data, flow, privacy) {
  let loop, pending, history = [];
  const originalIds = new Set();
  function reset() {
    loop = pending = undefined;
    originalIds.clear();
    history = [];
  }
  pi.on("session_tree", (_event, ctx) => {
    reset();
    flow.restore(ctx);
  });
  pi.on("context_with_system", (event, ctx) => {
    pending = undefined;
    const active = loop?.matches(ctx.model?.provider, ctx.model?.id);
    const status = active && loop.status();
    const trial = status && status.state !== "rollback";
    const reduce = trial || (!status && flow.enabled());
    // Filter entire records before any excerpt can split a credential.
    const safe = privacy.clean(event.messages,"context");
    const compact = reduce && compactTools(safe, originalIds, status?.state === "baseline", status?.minimum ?? 1024);
    if (trial) pending = { characters: compact.characters, byTool: compact.byTool };
    const plan = flow.context(compact?.messages ?? safe, compact?.characters ?? 0);
    const messages = plan.messages ?? compact?.messages ?? (safe === event.messages ? undefined : safe);
    if (messages) return { messages };
  });

  function finish(sample) {
    const removed = pending;
    pending = undefined;
    if (!loop || removed === undefined) return;
    const decision = loop.record(sample, removed);
    if (!decision) return;
    history = [...history.slice(-4), decision];
    data.decision(decision);
  }

  pi.registerCommand("provider-loop", {
    description: "Start, inspect or stop the context optimization loop",
    handler(args, ctx) {
      const mode = args.trim();
      const notify = text => ctx.ui.notify(text, "info");
      if (ctx.model && (!loop || mode === "start")) {
        const stored = data.recent(ctx.model.provider, ctx.model.id);
        if (stored.length) history = stored;
        else history = history.filter(item => item.measured.provider === ctx.model.provider && item.measured.model === ctx.model.id);
      }
      if (mode === "start") {
        if (!ctx.model) return notify("Select a model first.");
        if (loop && loop.status().state !== "rollback") return notify("Already running. Use /provider-loop stop first.");
        const prior = history.findLast(item => item.measured.provider === ctx.model.provider && item.measured.model === ctx.model.id);
        loop = createLoop(ctx.model.provider, ctx.model.id, prior);
        originalIds.clear();
        pending = undefined;
      } else if (mode === "stop") {
        loop = pending = undefined;
        originalIds.clear();
      } else if (mode === "graph") {
        return notify(Object.entries(graph).flatMap(([node, edges]) =>
          Object.entries(edges).map(([event, next]) => node + " → " + next + " (" + event + ")")).join("\n"));
      } else if (mode === "advise langfuse") {
        const route = langfuseAdvice(pi);
        if (!route.instruction) return notify(route.status);
        if (!ctx.hasUI || ctx.ui.getEditorText()?.trim()) return notify("Open an empty Pi editor first.");
        ctx.ui.setEditorText(route.instruction);
        return;
      } else if (mode === "advise") {
        if (!history.length) return notify("No completed comparison for this model yet.");
        if (!ctx.hasUI || ctx.ui.getEditorText()?.trim()) return notify("Open an empty Pi editor first.");
        const comparisons = history.slice(-2).map(item => ({
          omittedCharacters: item.byTool, decision: item.reason,
          before: metrics(item.baseline), after: metrics(item.measured),
        }));
        ctx.ui.setEditorText("Review these local before/after measurements. Suggest one experiment to reduce tokens or latency. " +
          "Distinguish observations from causes. Do not change files or settings.\n" + JSON.stringify(comparisons));
        return;
      } else if (mode === "json") {
        return notify(JSON.stringify({ graph, current: loop?.status() ?? null, history }, null, 2));
      } else if (mode && mode !== "status") {
        return notify("Use /provider-loop start, status, graph, json, advise [langfuse] or stop.");
      }
      const current = loop?.status();
      const latest = current?.last ?? history.at(-1);
      const lines = [current ? current.provider + "/" + current.model + " · " + current.state : "Loop off"];
      if (current && !loop.matches(ctx.model?.provider, ctx.model?.id)) lines.push("Paused on this model.");
      if (current?.state === "watch") lines.push("Waiting for a repeated tool result of at least " + current.minimum + " characters.");
      else if (current && current.state !== "rollback") lines.push(current.count + "/3 samples · " + current.characters + " characters omitted");
      if (latest) lines.push(
        "Last comparison: " + latest.measured.provider + "/" + latest.measured.model + " · " + latest.state + " · " + latest.reason,
        "Before: " + summary(latest.baseline),
        "After:  " + summary(latest.measured),
        "Characters omitted: " + Object.entries(latest.byTool).map(([name, count]) => name + " " + count).join(", "),
      );
      notify(lines.join("\n"));
    },
  });
  return { finish, reset };
}
