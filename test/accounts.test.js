import { test } from 'node:test';
import assert from 'node:assert/strict';
import activate,{registerAccounts,percentages,liveQuota} from '../index.js';

test('native priority is opt-in and provider-scoped',async()=>{
 const h=harness();activate(h.pi);
 for (const [provider,api] of [['openai','openai-responses'],['openai-codex','openai-codex-responses']]){
  const ctx={model:{provider,api,id:'test-model'},ui:{notify(){}}};
  const ev={payload:{model:'test-model'}};
  assert.equal(h.events.before_provider_request(ev,ctx),undefined);
  await h.commands['codex-fast'].handler('on',ctx);
  assert.equal(h.events.before_provider_request(ev,ctx).service_tier,'priority');
  assert.equal(h.events.before_provider_request({payload:{model:'other'}},ctx),undefined);
  assert.equal(h.events.before_provider_request(ev,{model:{...ctx.model,provider:'third-party'}}),undefined);
  h.events.session_start();assert.equal(h.events.before_provider_request(ev,ctx),undefined);
 }
});
test('live quota stays on the account origin and rejects redirects',async()=>{
 const payload=Buffer.from(JSON.stringify({"https://api.openai.com/auth":{chatgpt_account_id:"fixture"}})).toString("base64url");
 const got=await liveQuota("mock."+payload+".mock",async(url,opts)=>{
   assert.equal(url,"https://chatgpt.com/backend-api/wham/usage");assert.equal(opts.redirect,"error");
   assert.equal(opts.headers["ChatGPT-Account-Id"],"fixture");
   return {ok:true,json:async()=>({rate_limit:{primary_window:{used_percent:12}}})};
 });assert.deepEqual(got,["primary: 12% used"]);
 await assert.rejects(liveQuota("invalid",()=>assert.fail("no request for malformed credentials")));
});
function harness() {
  const providers=[], commands={},events={};
  return {providers,commands,events,pi:{registerProvider:p=>providers.push(p),registerCommand:(n,c)=>{commands[n]=c},on:(n,c)=>{events[n]=c}}};
}
test('real Pi catalog has separate OAuth slots without logging anyone in',()=>{
  const h=harness(); activate(h.pi); assert.equal(h.providers.length,2);
  assert.notEqual(h.providers[0].id,h.providers[1].id);
  for(const p of h.providers){assert.equal(typeof p.auth.oauth.login,'function');assert.ok(p.getModels().length);assert.ok(p.getModels().every(m=>m.provider===p.id));assert.equal(p.baseUrl,'https://chatgpt.com/backend-api');}
});
test('priority and observations stay with the selected slot; no fallback or raw headers',async()=>{
 const h=harness(); registerAccounts(h.pi,()=>({auth:{oauth:{}},getModels:()=>[],streamSimple:(_m,_c,o)=>o}));
 const [a,b]=h.providers; let message; const ctx={model:{provider:a.id},ui:{notify:m=>{message=m}}};
 await h.commands['codex-fast'].handler('on',ctx);
 for(const p of [a,b]){let called=false; const opts=p.streamSimple({}, {},{onPayload:()=>({model:'original'}),onResponse:()=>{called=true}});
 const payload=await opts.onPayload({});assert.equal(payload.model,'original');assert.equal(payload.service_tier,p===a?'priority':undefined);
 if(p===a){await opts.onResponse({headers:{'x-codex-primary-used-percent':'18.5','unrelated':'do-not-show'}});assert.ok(called)}}
 await h.commands['codex-usage'].handler('',ctx);assert.match(message,/personal: .*18.5% used/);assert.match(message,/work: not reported/);assert.doesNotMatch(message,/do-not-show/);
 h.events.session_start();assert.deepEqual(await a.streamSimple({},{}).onPayload({}),{});
 assert.deepEqual(percentages({'x-codex-secondary-used-percent':'101'}),[]);
});
