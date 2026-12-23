// Excerpts are request views only. The original stays in the session or in
// the host's recall store. Diagnostic lines in the omitted middle are kept
// when a tool can produce logs or code output.
const diagnostic = /\b(?:error|failed|failure|panic|fatal|exception|warning|traceback|denied|timed? out|not found|assertion|exit code)\b/i;

export function diagnosticExcerpt(text, id, limit, recall = "flow_recall") {
  if (!Number.isFinite(limit) || text.length <= limit) return text;
  const head = Math.floor(limit * 0.27);
  const tail = Math.floor(limit * 0.38);
  const end = text.length - tail;
  const marker = "\n[… excerpt of " + text.length + " chars; " + recall + " id=" + id +
    " offset=" + head + " or search by query …]\n";
  let budget = limit - head - tail - marker.length;
  if (budget < 0) return text;
  const highlights = [];
  const seen = new Set();
  for (let offset = head; offset < end && budget > 32;) {
    const newline = text.indexOf("\n", offset);
    const next = newline < 0 ? end : Math.min(newline, end);
    const line = text.slice(offset, next);
    const match = diagnostic.exec(line);
    if (match) {
      const start = Math.max(0, match.index - 80);
      const part = line.slice(start, start + 300).trimEnd();
      const summary = ("@" + (offset + start) + " " + part + "\n").slice(0, budget);
      if (!seen.has(part)) {
        seen.add(part);
        highlights.push(summary);
        budget -= summary.length;
      }
    }
    offset = next + 1;
  }
  return text.slice(0, head) + marker + highlights.join("") + text.slice(end);
}

export function simpleExcerpt(text, id, limit, recall = "flow_recall") {
  if (!Number.isFinite(limit) || text.length <= limit) return text;
  let head = Math.floor(limit * 0.6);
  let marker = "\n[… " + (text.length - limit) + " characters omitted; " + recall +
    " id=" + id + " offset=" + head + " or search by query …]\n";
  const body = limit - marker.length;
  if (body < 40) return text.slice(0, Math.max(0, limit - 1)) + (limit > 1 ? "…" : "");
  head = Math.floor(body * 0.6);
  const tail = body - head;
  marker = "\n[… " + (text.length - body) + " characters omitted; " + recall +
    " id=" + id + " offset=" + head + " or search by query …]\n";
  return text.slice(0, head) + marker + text.slice(-tail);
}
