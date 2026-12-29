import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { piHistoryPath } from "../src/hosts/pi/commands/data.js";

test("Pi history defaults and explicit paths still work without an opt-out", t => {
  const home = mkdtempSync(join(tmpdir(), "pi-history-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const dir = join(home, ".pi", "agent", "openai-pi");
  assert.equal(piHistoryPath(home), join(dir, "history.sqlite"));
  assert.equal(piHistoryPath(home, "custom"), "custom");
  assert.equal(piHistoryPath(home, "off"), "off");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "history.off"), "");
  assert.equal(piHistoryPath(home), "off");
  assert.equal(piHistoryPath(home, "custom"), "off");
});

test("an unreadable policy path must not enable storage", t => {
  const home = mkdtempSync(join(tmpdir(), "pi-history-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  writeFileSync(join(home, ".pi"), "not a directory");
  assert.equal(piHistoryPath(home, "custom"), "off");
});
