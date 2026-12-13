import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promptCacheTiers } from '../index.js';

// Pi sends prompt_cache_retention "24h" for a long request, or prompt_cache_options
// ttl "30m" when the model accepts an explicit ttl. The declared tier must match,
// or Pi knows no lifetime and stops warming the cache in long-retention mode.
test('the long tier follows the wire form Pi picks for that model',()=>{
  assert.deepEqual(promptCacheTiers({}),{short:300,long:86400});
  assert.deepEqual(promptCacheTiers({compat:{}}),{short:300,long:86400});
  assert.deepEqual(promptCacheTiers({compat:{supportsExplicitPromptCacheMode:true}}),{short:300,long:1800});
  assert.deepEqual(promptCacheTiers(undefined),{short:300,long:86400});
});
