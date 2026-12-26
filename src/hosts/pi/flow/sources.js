import { createReadStream } from "node:fs";
import { open, readdir, stat } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { homedir } from "node:os";

// Drive exports can contain several agents, databases, logs and overlapping
// copies of sessions. Read only JSONL entries, never extract archive paths.
async function* archive(path) {
  const { default: yauzl } = await import("yauzl");
  const zip = await yauzl.openPromise(path);
  for await (const entry of zip.eachEntry()) {
    if (!/\.jsonl$/i.test(entry.fileName) || !entry.uncompressedSize) continue;
    yield { input: await zip.openReadStreamPromise(entry), zipped: true };
  }
}

const snapshot = /^([a-f0-9-]{36})(?: ?\(\d+\)|-\d+)?\.db$/i;
async function* directory(path, databases, children) {
  for (const entry of await readdir(path, { withFileTypes: true })) {
    const file = join(path, entry.name);
    if (entry.isDirectory()) yield* directory(file, databases, children);
    else if (entry.isFile() && snapshot.test(entry.name)) databases.push(file);
    else if (entry.isFile() && basename(path) === "subagents" && /^[a-f0-9-]{36}\.json$/i.test(entry.name)) {
      try {
        const handle = await open(file, "r");
        try {
          if ((await handle.stat()).size > 65536) continue;
          const info = JSON.parse(await handle.readFile("utf8"));
          if (info?.subagentDescriptor && info.conversationId === entry.name.slice(0,-5)) children.add(info.conversationId);
        } finally {
          await handle.close();
        }
      } catch { /* Optional subagent labels may be incomplete. */ }
    } else if (entry.isFile() && /\.jsonl$/i.test(entry.name)) yield { input: createReadStream(file) };
  }
}

export async function* sessionSources(path) {
  const root = path ? resolve(path.replace(/^~(?=\/)/, homedir())) :
    join(process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi/agent"), "sessions");
  if ((await stat(root)).isDirectory()) {
    const databases = [], children = new Set();
    yield* directory(root,databases,children);
    // Let JSONL supply model and workload labels before processing snapshots.
    for (const file of databases) yield { file, children };
  } else if (/\.db$/i.test(root)) yield { file: root, children: new Set() };
  else if (/\.zip$/i.test(root)) yield* archive(root);
  else if (/\.jsonl$/i.test(root)) yield { input: createReadStream(root) };
  else throw Object.assign(new Error("Expected a session file, database snapshot or ZIP"), { code: "UNSUPPORTED_FORMAT" });
}

// A stream error aborts the import. Only a small first line is needed to
// decide whether a ZIP member belongs to Pi.
export async function* sessionLines(input, zipped) {
  let buffer = "", header = zipped;
  input.setEncoding("utf8");
  for await (const chunk of input) {
    buffer += chunk;
    let start = 0, end;
    while ((end = buffer.indexOf("\n", start)) !== -1) {
      const line = buffer.slice(start,end);
      start = end + 1;
      if (!line.trim()) continue;
      if (header && line.length > 4194304) return;
      header = false;
      yield line;
    }
    buffer = buffer.slice(start);
    if (header && buffer.length > 4194304) return;
  }
  if (buffer.trim()) yield buffer;
}
