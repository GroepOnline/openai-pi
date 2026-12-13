import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getPromptCacheTtlMs } from '@earendil-works/pi-ai';
import { promptCacheTiers } from '../index.js';

// Runs against Pi's own implementation, not a copy: the tiers the extension
// declares are only worth anything if Pi reads them for the retention it uses.
const model = (compat) => ({ api: 'openai-responses', provider: 'openai-codex', promptCache: promptCacheTiers({ compat }) });

test('Pi knows a lifetime for both retention modes the extension declares',()=>{
  const plain = model({});
  assert.equal(getPromptCacheTtlMs(plain,{cacheRetention:'short'}),300_000);
  assert.equal(getPromptCacheTtlMs(plain,{cacheRetention:'long'}),86_400_000);
  const explicit = model({supportsExplicitPromptCacheMode:true});
  assert.equal(getPromptCacheTtlMs(explicit,{cacheRetention:'short'}),300_000);
  assert.equal(getPromptCacheTtlMs(explicit,{cacheRetention:'long'}),1_800_000);
  assert.equal(getPromptCacheTtlMs(plain,{cacheRetention:'none'}),undefined);
});

test('without the long tier Pi drops warming entirely in long retention',()=>{
  const shortOnly = { ...model({}), promptCache: { short: 300 } };
  assert.equal(getPromptCacheTtlMs(shortOnly,{cacheRetention:'long'}),undefined);
});
