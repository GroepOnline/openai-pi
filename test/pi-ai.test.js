import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { providers } from '../pi-ai.js';

// A fake managed install proves the extension follows the release Pi reports
// instead of a pinned copy that can drift behind a Pi upgrade.
function install(version, marker, root = mkdtempSync(join(tmpdir(), 'openai-pi-install-'))) {
  const dir = join(root, 'releases', version, 'node_modules/@earendil-works/pi-ai/dist/providers');
  mkdirSync(dir, { recursive: true });
  for (const name of ['openai', 'openai-codex']) {
    const factory = name === 'openai' ? 'openaiProvider' : 'openaiCodexProvider';
    writeFileSync(join(dir, name + '.js'), 'export function ' + factory + '() { return { marker: ' + JSON.stringify(marker) + ' }; }\n');
  }
  writeFileSync(join(root, 'current-version'), version + '\n');
  return root;
}

test('providers come from the release Pi is running, including after an upgrade', async () => {
  const root = install('9.9.1', 'first');
  process.env.PI_MANAGED_INSTALL_ROOT = root;
  try {
    const [openai, codex] = await providers();
    assert.deepEqual([openai(), codex()], [{ marker: 'first' }, { marker: 'first' }]);
    writeFileSync(join(root, 'current-version'), '9.9.2\n');
    install('9.9.2', 'upgraded', root);
    assert.deepEqual((await providers()).map(f => f()), [{ marker: 'upgraded' }, { marker: 'upgraded' }]);
  } finally {
    delete process.env.PI_MANAGED_INSTALL_ROOT;
  }
});

test('a broken Pi install fails loudly instead of falling back silently', async () => {
  const missing = mkdtempSync(join(tmpdir(), 'openai-pi-broken-'));
  const partial = mkdtempSync(join(tmpdir(), 'openai-pi-partial-'));
  writeFileSync(join(partial, 'current-version'), '9.9.3\n');
  // An explicitly configured install without a version, and one without the
  // provider modules, must not silently fall back to the peer dependency.
  for (const [root, expected] of [[missing, /no readable Pi current-version/], [partial, /has no openai\.js/]]) {
    process.env.PI_MANAGED_INSTALL_ROOT = root;
    try {
      await assert.rejects(providers(), expected);
    } finally {
      delete process.env.PI_MANAGED_INSTALL_ROOT;
    }
  }
});

test('the live Pi install provides both real provider factories', async () => {
  const [openai, codex] = await providers();
  assert.deepEqual([openai().id, codex().id], ['openai', 'openai-codex']);
});

test('an explicitly managed install without a version marker reports the marker error', async () => {
  const previous = process.env.PI_MANAGED_INSTALL_ROOT;
  process.env.PI_MANAGED_INSTALL_ROOT = mkdtempSync(join(tmpdir(), 'openai-pi-no-version-'));
  try {
    await assert.rejects(providers(), /current-version/);
  } finally {
    if (previous === undefined) delete process.env.PI_MANAGED_INSTALL_ROOT;
    else process.env.PI_MANAGED_INSTALL_ROOT = previous;
  }
});

test('rejects invalid version markers before attempting a provider import', async () => {
  const root = mkdtempSync(join(tmpdir(), 'openai-pi-invalid-version-'));
  const previous = process.env.PI_MANAGED_INSTALL_ROOT;
  process.env.PI_MANAGED_INSTALL_ROOT = root;
  try {
    writeFileSync(join(root, 'current-version'), '9.9.9/../../outside\n');
    await assert.rejects(providers(), /unreadable Pi current-version/);
  } finally {
    if (previous === undefined) delete process.env.PI_MANAGED_INSTALL_ROOT;
    else process.env.PI_MANAGED_INSTALL_ROOT = previous;
  }
});
