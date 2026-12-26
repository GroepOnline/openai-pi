import { lessonFor, recovery } from "../../../core/practice.js";
import { sequence } from "./formats.js";
import { codemodePolicy, bashPolicy, selectLearnedRoute } from "../../../core/tuning.js";
import { profiles, guidelineFor, workload, chooseProfile, compareRuns, recommendations } from "../../../core/workload.js";
import { createContextPlanner, registerRecall } from "./context.js";
import { compareView, dashboard, toolsView } from "./view.js";
import { insights } from "../../../core/insights.js";
import { toolBucket } from "./import.js";

function fresh() {
  return { mode: "off", profile: "off", task: "general", live: false, hidden: 0, schemaChars: 0,
    goal: "off", bashSizes: [], codemodeSizes: [], budget: 0, cost: 0, omitted: 0, bindings: new Map(), tools: new Map(), previous: new Map(),
    cache: { drops: 0, warm: 0, stopped: 0 }, toolSizes: {}, samples: [], trim: 0 };
}
const helperNames = ["flow_recall", "provider_performance"];

export function registerFlow(pi, data, snapshot) {
  let state = fresh();
  const planner = createContextPlanner();
  const current = ctx => snapshot().find(row => row.provider === ctx.model?.provider && row.model === ctx.model?.id);
  const render = ctx => {
    if (ctx?.ui?.setWidget && state.live) ctx.ui.setWidget("provider-flow", dashboard(state, ctx, current(ctx)));
  };
  const bindingKey = (ctx, profile) => ctx.model.provider + ":" + profile;
  const availableModels = ctx => (ctx.scopedModels?.length ? ctx.scopedModels.map(s => s.model)
    : ctx.modelRegistry.getAvailable()).filter(m => m.provider === ctx.model.provider);
  const historical = (ctx, task) => data.policy(ctx.model?.provider, task)?.comparisons ?? [];
  const pinned = ctx => Object.keys(profiles).filter(p => p !== "off")
    .map(p => p + ": " + (state.bindings.get(bindingKey(ctx,p)) ?? "current")).join(" · ");

  const profileEntry = "openai-pi.flow";
  function persist() {
    const { mode, goal, budget, live, initialThinking, bindings } = state;
    pi.appendEntry?.(profileEntry, { mode, goal, budget, live, initialThinking, bindings: [...bindings] });
  }
  function restore(ctx) {
    const entry = ctx?.sessionManager?.getBranch?.().findLast(item => item.type === "custom" && item.customType === profileEntry);
    const saved = entry?.data;
    if (state.live && !saved?.live) ctx?.ui?.setWidget?.("provider-flow", undefined);
    state.mode = data.defaultMode() ?? "off";
    state.profile = chooseProfile(state.mode,state.task,0);
    state.goal = "off";
    state.initialThinking = state.route = state.selection = state.policy = state.codemodePolicy = state.lesson = undefined;
    state.origin = state.codemodeOrigin = undefined;
    state.bindings.clear();
    state.live = false;
    state.budget = state.hidden = state.schemaChars = 0;
    planner.reset();
    if (saved && ["off","auto","lean","build","deep"].includes(saved.mode)) {
      state.mode = saved.mode;
      state.profile = chooseProfile(saved.mode, state.task, 0);
      state.live = !!saved.live;
      state.goal = saved.goal;
      state.budget = saved.budget;
      state.bindings = new Map(saved.bindings);
      state.initialThinking = saved.initialThinking;
    }
    if (!saved && state.mode !== "off") state.initialThinking = pi.getThinkingLevel?.();
    state.removeHelpers = state.mode === "off" && !!entry;
    render(ctx);
  }

  function prepareLoadout({ declared, callable, getPromptGuidelines }) {
    state.hidden = state.schemaChars = 0;
    if (state.profile === "off" || !declared.some(t => t.name === "codemode")) return;
    const accessible = new Set(callable.map(t => t.name));
    const hiddenDeclarations = [];
    for (const tool of declared) {
      if (!tool.name.startsWith("mcp__") || !accessible.has(tool.name)) continue;
      if (getPromptGuidelines(tool.name).length) continue;
      hiddenDeclarations.push(tool.name);
      state.schemaChars += JSON.stringify(tool.parameters ?? {}).length + (tool.description?.length ?? 0);
    }
    state.hidden = hiddenDeclarations.length;
    return { hiddenDeclarations };
  }
  registerRecall(pi);
  pi.registerTool?.({
    name: "provider_performance", label: "Provider performance", defaultActive: false,
    description: "Inspect this model's session measurements and historical workload comparisons, without viewing prior messages.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    prepareLoadout,
    async execute(_id, _args, _signal, _update, ctx) {
      const row = current(ctx);
      const peers = historical(ctx, state.task);
      const compact = { task: state.task, profile: state.profile, current: row,
        recovery: state.recovery?.hint, lesson: state.lesson, suggestions: row ? insights([row]) : [], history: peers.slice(0,4),
        slowTools: [...state.tools].sort((a,b) => b[1].ms - a[1].ms).slice(0,3),
        cache: state.cache, omittedCharacters: state.omitted };
      return { content: [{ type: "text", text: JSON.stringify(compact) }], details: {} };
    },
  });

  async function prepare(event, ctx) {
    state.recovery = undefined;
    state.turn = Date.now();
    if (event.prompt != null) state.task = workload(event.prompt, state.task);
    if (state.mode === "off" || !ctx.model) {
      // Pi replays tool declarations when resuming or navigating a branch.
      if (state.removeHelpers && event.systemPromptOptions) {
        const options = event.systemPromptOptions;
        options.selectedTools = options.selectedTools.filter(name => !helperNames.includes(name));
        state.removeHelpers = false;
      }
      return;
    }
    const context = ctx.getContextUsage?.();
    const pressure = (context?.tokens ?? 0) / (context?.contextWindow || ctx.model.contextWindow || Infinity);
    const profile = chooseProfile(state.mode, state.task, pressure);
    state.profile = profile;
    const policy = data.policy(ctx.model.provider,state.task);
    state.policy = policy?.limits?.[profile] ?? bashPolicy([],profile);
    state.codemodePolicy = policy?.codemodeLimits?.[profile] ?? codemodePolicy([],profile);
    state.origin = policy?.origin ?? "defaults";
    state.codemodeOrigin = policy?.codemodeOrigin ?? "defaults";
    state.lesson = lessonFor(data.practices(), state.task);
    const binding = state.bindings.get(bindingKey(ctx, profile));
    state.route = !binding && state.goal !== "off"
      ? selectLearnedRoute(policy?.routes ?? [], availableModels(ctx), ctx.model, state.goal) : undefined;
    const id = binding ?? state.route?.model;
    state.selection = binding ? "bound" : state.goal === "off" ? "current model"
      : !state.route ? "insufficient history" : id === ctx.model.id ? "kept current model" : "historical " + state.goal;
    if (id && id !== ctx.model.id) {
      const target = availableModels(ctx).find(m => m.id === id);
      if (target && await pi.setModel(target)) ctx.ui.notify("Flow " + profile + " → " + id + " · " + state.selection, "info");
      else state.selection = "target unavailable";
    }
    const options = event.systemPromptOptions;
    if (options) {
      const registered = new Set(pi.getAllTools().map(t => t.name));
      options.selectedTools = [...new Set([...options.selectedTools, ...helperNames.filter(n => registered.has(n))])];
      options.promptGuidelines.push(guidelineFor(state.mode, profile));
      if (state.lesson) options.promptGuidelines.push(state.lesson.hint);
      if (options.selectedTools.includes("codemode") && options.selectedTools.some(t => t.startsWith("mcp__")))
        options.promptGuidelines.push("Discover MCP tools through codemode api() and searchTools() before calling them.");
    }
    const thinking = profiles[profile].thinking;
    if (ctx.model.reasoning && pi.getThinkingLevel() !== thinking) pi.setThinkingLevel(thinking);
    render(ctx);
  }
  pi.on("tool_execution_end", (event, ctx) => {
    if (state.profile !== "off") {
      state.recovery = recovery(state.recovery,event,sequence([event.toolName])[0],
        event.isError && state.recovery ? data.practices().failures : undefined);
      if (state.recovery?.hint) ctx?.ui?.notify?.(state.recovery.hint,"info");
    }
    const key = event.toolName;
    const stats = state.tools.get(key) ?? { calls: 0, characters: 0, ms: 0, errors: 0 };
    const chars = event.result?.content?.reduce((sum,part) => sum + (part.text?.length ?? 0),0) ?? 0;
    stats.calls++;
    stats.characters += chars;
    stats.ms += event.durationMs ?? 0;
    if (event.isError) stats.errors++;
    state.tools.set(key,stats);
    const category = toolBucket(key);
    if (category === "bash" && !event.isError && chars) state.bashSizes.push(chars);
    if (category === "codemode" && !event.isError && chars) state.codemodeSizes.push(chars);
    state.toolSizes[category] = (state.toolSizes[category] ?? 0) + chars;
  });
  pi.on("cache_warming_decision", event => {
    const benefit = event.missCost * event.continuationProbability;
    const stop = state.profile === "lean" && event.warmCost >= benefit;
    const action = stop ? "stop" : event.action;
    state.cache[action === "warm" ? "warm" : "stopped"]++;
    state.cache.last = { action, cost: event.warmCost, expectedBenefit: benefit };
    if (stop) return { action: "stop" };
  });
  pi.on("agent_settled", (_event, ctx) => render(ctx));

  function context(messages, duplicateCharacters) {
    const limit = state.profile === "off" ? Infinity : state.budget || profiles[state.profile].limit;
    const result = planner.plan(messages, limit,
      state.profile !== "off" && pi.getActiveTools?.().includes("flow_recall"),
      { bash: state.policy?.limit, codemode: state.codemodePolicy?.limit });
    state.context = result.stats;
    state.trim = result.omitted + duplicateCharacters;
    return result;
  }

  function record(sample, message) {
    if (!sample.usage) return;
    const { input, cacheRead, cacheWrite, cost } = sample.usage;
    const prompt = input + cacheRead + cacheWrite;
    const key = sample.provider + "/" + sample.model;
    const previous = state.previous.get(key);
    if (prompt > 0) {
      const ratio = cacheRead / prompt;
      if (previous && previous.ratio - ratio > 0.25 && previous.prompt > 2000) {
        state.cache.drops++;
        state.cache.lastDrop = { from: Math.round(previous.ratio*100), to: Math.round(ratio*100),
          promptChange: prompt - previous.prompt, profileChange: previous.profile !== state.profile };
      }
      state.previous.set(key, { ratio, prompt, profile: state.profile });
    }
    const tools = sequence(Array.isArray(message.content) ? message.content.filter(p => p?.type === "toolCall").map(p => p.name) : []);
    Object.assign(sample, { tools, turn: state.turn, profile: state.profile, task: state.task, timestamp: message.timestamp,
      omitted: state.trim, toolSizes: state.toolSizes, bashSizes: state.bashSizes, codemodeSizes: state.codemodeSizes, costUSD: Number.isFinite(cost?.total) ? cost.total : undefined });
    state.cost += sample.costUSD ?? 0;
    state.omitted += state.trim;
    state.samples.push({ ...sample, usage: { input, cacheRead, cacheWrite, output: sample.usage.output } });
    if (state.samples.length > 500) state.samples.shift();
    state.toolSizes = {};
    state.bashSizes = [];
    state.codemodeSizes = [];
    state.trim = 0;
  }

  const menu = {
    "Live · toggle dashboard": "live", "Auto · choose profile by task": "auto",
    "Lean · low reasoning, 12k tool chars": "lean", "Build · medium reasoning, 36k": "build",
    "Deep · high reasoning, 90k": "deep", "Inspect tools and context": "tools",
    "Cache and warming": "cache", "Compare models and profiles": "history",
    "Agent history and batching": "patterns", "Tool errors and subagents": "outcomes",
    "Compare all providers": "compare", "Why this profile and model?": "why",
    "Learned Bash limits": "learn", "Route by history": "route",
    "Choose a model": "models", "Draft advice for the agent": "advise",
    "Turn off optimization": "off",
  };
  pi.registerCommand("flow", {
    description: "Performance dashboard, context budgets, model routing and task profiles",
    async handler(args, ctx) {
      let cmd = args.trim();
      const show = text => ctx.ui.notify(text, "info");
      if (!cmd && ctx.hasUI) {
        const choice = await ctx.ui.select("Flow · " + state.mode, Object.keys(menu));
        if (!choice) return;
        cmd = menu[choice];
      }
      const [action, value] = cmd.split(/\s+/);
      if (!cmd || cmd === "status") return show(dashboard(state,ctx,current(ctx)).join("\n"));
      if (action === "default") {
        if (value && !["auto","off"].includes(value)) return show("Use /flow default auto|off.");
        const mode = data.defaultMode(value);
        return show(mode ? "Flow default " + mode + " · for new sessions; saved session choices take priority." : "SQLite is off.");
      }
      if (action === "outcomes") {
        const { failures = [], delegation: d } = data.practices();
        if (!failures.length && !d?.observed) return show("Import a Pi session or an extracted Antigravity database with /provider-data import.");
        const lines = ["Imported tool errors / completed calls · next error after failure vs success"];
        for (const f of failures) {
          lines.push(f.source + " / " + f.kind + " · " + f.errors + "/" + f.calls +
            (f.afterFailure ? " · " + f.failedAgain + "/" + f.afterFailure + " vs " +
              (f.afterSuccess ? f.failedNext + "/" + f.afterSuccess : "—") : ""));
        }
        if (d?.observed && !d.responses) lines.push("Antigravity · subagent attribution unknown");
        if (d?.responses) lines.push("Antigravity · identified subagent responses " + d.responses + "/" + d.observed +
          " · " + d.output + " output tokens · " + d.errors + "/" + d.calls + " tool errors");
        lines.push("Follow-ups: adjacent single calls of the same family within a turn. A tool error does not imply a failed task.");
        return show(lines.join("\n"));
      }
      if (action === "patterns") {
        const task = value ?? state.task;
        const report = data.practices();
        const lesson = lessonFor(report,task);
        const rows = report.evidence.filter(row => row.task === task);
        return show([
          "Local archive and recent responses · all tasks",
          ...report.sources.map(s => s.source + " · " + s.responses + " responses · " + s.calls + " tool calls · " + s.multi + " multi-call responses"),
          task + " · median output tokens per tool · single vs grouped",
          ...rows.slice(0,8).map(r => r.source + (r.window ? " (recent)" : "") + " / " + r.model + " · " + r.kind + ": " +
            r.alone + " vs " + r.together + " (" + r.singles + " single / " + r.batches + " grouped) · " +
            r.wins + "/" + r.pairs + " paired turns lower" + (r.pairs ? " · median reduction " + r.pairedDifference + "%" : "")),
          lesson ? "Flow: " + lesson.hint + " · evidence: " + lesson.sources.join(", ") : "No consistent advantage established for this task.",
          "Observational only. No task quality or completion measurement.",
        ].join("\n"));
      }
      if (cmd === "why") {
        const route = state.route;
        const limits = state.policy;
        return show([
          "Workload " + state.task + " → " + state.profile + " · " + (state.selection ?? "no selection yet"),
          "Route " + state.goal + " · " + (ctx.model ? pinned(ctx) : "no model"),
          route && "Baseline " + route.baseline.model + " ×" + route.baseline.requests +
            " · best " + route.winner.model + " ×" + route.winner.requests +
            " · score improvement " + Math.round(route.gain * 100) + "% (15% required)",
          state.lesson && state.lesson.hint + " · " + state.lesson.sources.join(", "),
          limits && "Bash (" + state.origin + ") " + limits.limit + " chars · " + limits.calls + " samples · p90 " + (limits.p90 ?? "—"),
          state.codemodePolicy && "Codemode (" + state.codemodeOrigin + ") " + state.codemodePolicy.limit + " chars · " +
            state.codemodePolicy.calls + " samples · p90 " + (state.codemodePolicy.p90 ?? "—"),
          state.profile !== "off" && "Older tool results · " + (state.budget || profiles[state.profile].limit) + " character target",
          state.profile !== "off" && !pi.getActiveTools().includes("flow_recall") &&
            "Recall inactive. Allow flow_recall in --tools to enable excerpts on the next prompt.",
        ].filter(Boolean).join("\n"));
      }
      if (action === "learn") {
        const task = value ?? state.task;
        const learned = data.policy(ctx.model?.provider, task);
        const lines = ["Workload " + task + " · " + (learned?.count ?? 0) + " responses · successful results"];
        for (const profile of ["lean","build","deep"]) {
          const policy = learned?.limits?.[profile] ?? bashPolicy([], profile);
          lines.push(profile + " Bash (" + (learned?.origin ?? "defaults") + ") · " + policy.limit + " char limit · " +
            policy.large + "/" + policy.calls + " above limit · " + policy.excess + " excess chars · p90 " + (policy.p90 ?? "—"));
          const codemode = learned?.codemodeLimits?.[profile] ?? codemodePolicy([], profile);
          lines.push(profile + " Codemode (" + (learned?.codemodeOrigin ?? "defaults") + ") · " + codemode.limit + " char limit · " +
            codemode.large + "/" + codemode.calls + " above limit · " + codemode.excess + " excess chars · p90 " + (codemode.p90 ?? "—"));
        }
        if (state.route) lines.push("Last route: " + state.route.goal + " → " + state.route.model);
        return show(lines.join("\n"));
      }
      if (action === "route") {
        const goals = ["off", "speed", "throughput", "cost", "input"];
        const goal = value ?? (ctx.hasUI ? await ctx.ui.select("Route by · " + state.goal, goals) : undefined);
        if (!goals.includes(goal)) return show("Current: " + state.goal + " · /flow route " + goals.join("|"));
        state.goal = goal;
        persist();
        state.route = undefined;
        return show("Historical routing: " + goal + " · " + (state.mode === "off"
          ? "enable with /flow auto or a profile" : "active on next prompt; explicit bindings take precedence"));
      }
      if (cmd === "tools") return show(toolsView(state));
      if (cmd === "cache") {
        const cache = state.cache, last = cache.lastDrop;
        return show(["Cache · " + cache.drops + " drops over 25 points · " + cache.warm + " refresh decisions · " + cache.stopped + " stopped",
          last && "Last drop " + last.from + "% → " + last.to + "% · prompt change " + last.promptChange + " · profile changed: " + last.profileChange,
          cache.last && "Last warming: " + cache.last.action + " · cost " + cache.last.cost + " · expected benefit " + cache.last.expectedBenefit,
        ].filter(Boolean).join("\n"));
      }
      if (cmd === "live") {
        state.live = !state.live;
        persist();
        if (!state.live) ctx.ui.setWidget("provider-flow", undefined);
        render(ctx);
        return;
      }
      if (action === "compare") {
        const task = value ?? state.task;
        const samples = data.samples(null, task);
        return show(compareView(compareRuns(samples), "Providers · " + task + " · " + samples.length + " responses", true));
      }
      if (action === "history" || action === "session") {
        const samples = action === "session" ? state.samples : data.samples(ctx.model?.provider, value);
        return show(compareView(compareRuns(samples, { provider: ctx.model?.provider, task: value }),
          action + " · " + (value ?? "all workloads") + " · " + (ctx.model?.provider ?? "all providers")));
      }
      if (cmd === "models" || cmd === "advise") {
        if (!ctx.model) return show("Select a model first.");
        const ranked = historical(ctx, state.task);
        if (cmd === "advise") {
          if (!ctx.hasUI || ctx.ui.getEditorText()?.trim()) return show("Open an empty editor first.");
          const row = current(ctx);
          const evidence = { workload: state.task, session: row, cache: state.cache, recommendations: recommendations(ranked) };
          ctx.ui.setEditorText("Use these measurements to propose one concrete change to model choice, tool usage or context. Explain the tradeoff.\n" + JSON.stringify(evidence));
          return;
        }
        const models = availableModels(ctx);
        const options = models.map(m => {
          const stats = ranked.find(r => r.model === m.id);
          return m.id + (stats ? " · " + stats.requests + " calls · median " + (stats.medianMs ?? "?") + " ms" : "");
        });
        if (!ctx.hasUI) return show(options.join("\n"));
        const selected = await ctx.ui.select("Model · " + state.task, options);
        const model = models[options.indexOf(selected)];
        if (model) await pi.setModel(model);
        return;
      }
      if (action === "bind" || action === "unbind") {
        if (!ctx.model || !["lean","build","deep"].includes(value)) return show("Use /flow bind lean|build|deep on the chosen model.");
        if (action === "bind") state.bindings.set(bindingKey(ctx,value), ctx.model.id);
        else state.bindings.delete(bindingKey(ctx,value));
        persist();
        return show(pinned(ctx));
      }
      if (action === "budget") {
        const limit = Number(value);
        if (value !== "auto" && (!Number.isSafeInteger(limit) || limit < 2000)) return show("Use /flow budget auto or a character count ≥ 2000.");
        state.budget = value === "auto" ? 0 : limit;
        planner.reset();
        persist();
        return show("Tool character target: " + (state.budget || "profile default"));
      }
      if (["auto","lean","build","deep","off"].includes(cmd)) {
        if (state.mode === "off" && cmd !== "off") {
          state.initialThinking = pi.getThinkingLevel?.();
          state.removeHelpers = false;
        }
        state.mode = cmd;
        state.profile = chooseProfile(cmd, state.task, 0);
        planner.reset();
        if (cmd === "off") {
          state.removeHelpers = true;
          if (state.initialThinking !== undefined) pi.setThinkingLevel?.(state.initialThinking);
          state.initialThinking = undefined;
          state.route = state.selection = state.policy = state.codemodePolicy = state.lesson = undefined;
          state.origin = state.codemodeOrigin = undefined;
          pi.setActiveTools?.(pi.getActiveTools().filter(name => !helperNames.includes(name)));
          state.hidden = state.schemaChars = 0;
        }
        persist();
        render(ctx);
        return show("Flow " + cmd + " · applies on the next prompt");
      }
      show("Use /flow auto|lean|build|deep|off · default auto|off · live · tools · cache · learn · why · patterns · outcomes · compare · history · session · budget · models · bind · route · advise");
    },
  });

  return { prepare, context, record, restore, enabled: () => state.mode !== "off", reset(ctx) {
    if (state.live) ctx?.ui?.setWidget?.("provider-flow", undefined);
    state = fresh();
    restore(ctx);
  } };
}
