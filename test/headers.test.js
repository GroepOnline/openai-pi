import { test } from 'node:test';
import assert from 'node:assert/strict';
import { headerWindows, footerText } from '../index.js';
import { quotaObservation, describeQuota } from '../usage.js';

// Header names as the app-server itself reads them off every response.
test('window sizes come from the response headers, so the footer needs no network read',()=>{
  const headers={'x-codex-primary-used-percent':'55','x-codex-primary-window-minutes':'300',
    'x-codex-secondary-used-percent':'16','x-codex-secondary-window-minutes':'10080'};
  assert.deepEqual(headerWindows(headers),{primary:{percent:55,size:'5h'},secondary:{percent:16,size:'7d'}});
  assert.equal(footerText(headerWindows(headers)),'5h 55% · 7d 16%');
});

test('a window without a header keeps the conservative label and a bad percentage is dropped',()=>{
  assert.deepEqual(headerWindows({'x-codex-primary-used-percent':'5'}),{primary:{percent:5,size:undefined}});
  assert.equal(footerText(headerWindows({'x-codex-primary-used-percent':'5'})),'5h 5%');
  assert.deepEqual(headerWindows({'x-codex-primary-used-percent':'101'}),{});
  assert.deepEqual(headerWindows({'x-codex-primary-used-percent':'1','x-codex-primary-window-minutes':'0'}),{primary:{percent:1,size:undefined}});
});

test('one response header set becomes typed observations and their text',()=>{
  const headers={'x-codex-primary-used-percent':'55','x-codex-primary-window-minutes':'300',
    'x-codex-primary-reset-at':'1797160140','x-codex-credits-balance':'1234',
    'x-codex-rate-limit-reached-type':'primary'};
  const observation=quotaObservation(headers,{observedAt:'2026-12-13T00:00:00.000Z'});
  assert.deepEqual(observation.values,[
    {dimension:'subscription-used',window:'primary',unit:'percent',value:55},
    {dimension:'subscription-window',window:'primary',unit:'minutes',value:300},
    {dimension:'subscription-resets-at',window:'primary',unit:'unix-seconds',value:1797160140},
    {dimension:'subscription-limit-reached',unit:'boolean',value:true,window:'primary'},
    {dimension:'credits-remaining',unit:'credits',value:1234},
  ]);
  assert.deepEqual(describeQuota(observation,{now:1797156540*1000}),['primary: 55% used','primary resets in 1h','limit reached: primary','credits left: 1234']);
});

test('credits fall back to unlimited and to none, never to a guess',()=>{
  assert.deepEqual(describeQuota(quotaObservation({'x-codex-credits-unlimited':'true'})),['credits unlimited']);
  assert.deepEqual(describeQuota(quotaObservation({'x-codex-credits-has-credits':'false'})),['credits left: 0']);
  assert.equal(quotaObservation({}),null);
});
