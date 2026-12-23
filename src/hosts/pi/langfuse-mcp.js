// Ask Pi at command time: servers may still be connecting at startup and
// project trust, tool filters and adapters determine the effective tool set.
export function langfuseRoute(pi) {
  const server = process.env.OPENAI_PI_LANGFUSE_MCP || "langfuse";
  if (!/^[a-zA-Z0-9_-]+$/.test(server)) return { status: "Invalid MCP server alias." };
  const namespace = "mcp__" + server.replaceAll("-", "_");
  const active = new Set(pi.getActiveTools?.() ?? []);
  const tools = (pi.getAllTools?.() ?? []).filter(t =>
    t.name.startsWith(namespace + "__") && t.exposure !== "hidden");
  const indirect = tools.some(t => t.exposure === "codemode" || t.exposure === "deferred");
  const pending = pi.getPendingNamespaces?.().some(item => item.namespace.name === namespace);
  if (active.has("codemode") && (indirect || pending)) {
    return {
      status: namespace + (pending ? " · connecting" : " · codemode"),
      instruction: 'Use Pi codemode and inspect api("' + namespace + '") to discover the available tools.',
    };
  }
  if (indirect && active.has("tool_search")) {
    return {
      status: namespace + " · tool_search",
      instruction: "Use Pi tool_search to discover the available tools in " + namespace + ".",
    };
  }
  if (tools.some(tool => active.has(tool.name))) {
    return {
      status: namespace + " · direct",
      instruction: "Use the active Pi tools with prefix " + namespace + "__.",
    };
  }
  if (active.has("mcp") && !tools.length) {
    return {
      status: "mcp proxy · " + server + " availability unverified",
      instruction: "Use the Pi mcp proxy to discover tools for the existing server " + server + " only.",
    };
  }
  return { status: "No accessible Langfuse tools detected. Check /mcp in this session." };
}

export function langfuseAdvice(pi) {
  const route = langfuseRoute(pi);
  if (!route.instruction) return route;
  return {
    ...route,
    instruction: route.instruction + " Read only aggregate metrics for provider-loop.comparison from the last 7 days " +
      "in the configured Langfuse project. If the project is ambiguous, ask which to use. " +
      "Do not retrieve prompts, outputs or credentials, upload data, or change anything. " +
      "Compare trends in cache share, first-text latency and throughput. " +
      "These remote comparisons omit model and provider IDs; do not attribute them to a particular model. " +
      "If unavailable, say so. Suggest one measurable optimization.",
  };
}
