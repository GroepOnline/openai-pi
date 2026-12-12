import { zstdDecompressSync } from 'node:zlib';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import activate,{registerAccounts,percentages,liveQuota} from '../index.js';

test('live quota stays on the account origin and rejects redirects',async()=>{
 const payload=Buffer.from(JSON.stringify({"https://api.openai.com/auth":{chatgpt_account_id:"fixture"}})).toString("base64url");
 const got=await liveQuota("mock."+payload+".mock",async(url,opts)=>{
   assert.equal(url,"https://chatgpt.com/backend-api/wham/usage");assert.equal(opts.redirect,"error");
   assert.equal(opts.headers.Authorization,"Bearer mock."+payload+".mock");
   assert.equal(opts.headers["ChatGPT-Account-Id"],"fixture");
   return {ok:true,json:async()=>({rate_limit:{primary_window:{used_percent:12}}})};
 });assert.deepEqual(got,["primary: 12% used"]);
 await assert.rejects(liveQuota("invalid",()=>assert.fail("no request for malformed credentials")));
});
function harness() {
  const providers=[], commands={},events={};
  return {providers,commands,events,pi:{registerProvider:p=>providers.push(p),registerCommand:(n,c)=>{commands[n]=c},on:(n,c)=>{events[n]=c}}};
}
test('native catalog keeps non-chat operations and shows named accounts and Fast aliases',async()=>{
 const h=harness(); await activate(h.pi);
 for (const id of ['openai','openai-codex']) {
   for (const key of [id,id+'-personal',id+'-work']) {
     const provider=h.providers.find(p=>p.id===key);
     if (id === 'openai' && key !== id) assert.equal(provider.auth.oauth,undefined);
     else assert.equal(typeof provider.auth.oauth.login,'function');
     assert.ok(provider.getModels().some(m=>m.id.endsWith('-fast')));
     assert.ok(provider.getModels().every(m=>m.provider===key));
   assert.ok(provider.getModels().every(m=>m.promptCache?.short===300));
   }
 }
 const native=h.providers.find(p=>p.id==='openai');
 assert.ok(native.getAllModels().some(m=>m.type==='classifier'));
 const slot=h.providers.find(p=>p.id==='openai-work');
 assert.equal(await slot.auth.apiKey.resolve({credential:undefined,ctx:{env:()=>assert.fail('native key fallback')}}),undefined);
});
test('both stream paths map aliases, preserve normal calls and report isolated observations',async()=>{
 const h=harness(), model={id:'fixture',api:'openai-responses',name:'Fixture'};
 let calls=0;
 const stream=(m,_c,opts)=>{calls++;return {m,opts}};
 const factory=()=>({id:'openai',name:'OpenAI',auth:{},getModels:()=>[model],getAllModels:()=>[model],stream,streamSimple:stream});
 registerAccounts(h.pi,[factory],'red,blue');const [native,red,blue]=h.providers;
 const ctx={model:{...model,provider:red.id},ui:{notify:m=>{ctx.message=m}}};
 for(const fn of ['stream','streamSimple']){
   const fast=red[fn](red.getModels()[1],{},{});assert.equal(fast.m.id,'fixture');assert.equal(fast.opts.serviceTier,'priority');
   assert.equal((await fast.opts.onPayload({model:'fixture'})).service_tier,'priority');
   assert.equal(red[fn](red.getModels()[0],{},{}).opts.serviceTier,undefined);
 }
 await h.commands['codex-fast'].handler('on',ctx);
 const normal=red.stream(ctx.model,{},{});assert.equal(normal.opts.serviceTier,'priority');
 assert.equal(blue.stream(model,{},{}).opts.serviceTier,undefined);assert.equal(native.stream(model,{},{}).opts.serviceTier,undefined);
 await normal.opts.onResponse({headers:{'x-ratelimit-remaining-requests':'42','x-codex-secondary-used-percent':'29','private':'never-log'}});
 await h.commands['codex-usage'].handler('',ctx);assert.match(ctx.message,/openai-red: .*secondary: 29% used, requests remaining: 42/);assert.doesNotMatch(ctx.message,/never-log/);
 h.events.session_start();await normal.opts.onResponse({headers:{'x-codex-primary-used-percent':'55'}});
 await h.commands['codex-usage'].handler('',ctx);assert.doesNotMatch(ctx.message,/% used/);
 for(const [i,u] of [{input:1000,cacheRead:0,cacheWrite:0,output:50,reasoning:0},{input:200,cacheRead:800,cacheWrite:0,output:50,reasoning:20}].entries())
   h.events.message_end({message:{provider:red.id,usage:u}});
 h.events.message_end({message:{provider:'other',usage:{input:9999,cacheRead:0,output:0}}});
 await h.commands['codex-usage'].handler('',ctx);
 assert.match(ctx.message,/openai-red: 40% of prompt cached · 2\.0k prompt · 100 output \(20 reasoning\) · 2 requests/);
 assert.match(ctx.message,/openai-blue: no tokens this session/);
 assert.equal(calls,7);
});
test('real Pi transports send the original model and priority on named API and subscription slots',async()=>{
 const h=harness(); await activate(h.pi);
 const claim=Buffer.from(JSON.stringify({"https://api.openai.com/auth":{chatgpt_account_id:"fixture"}})).toString("base64url");
 for (const id of ['openai-work','openai-codex-work']) {
   const p=h.providers.find(entry=>entry.id===id);
   const fast=p.getModels().find(m=>m.id.endsWith('-fast'));
   let observed;
   const opts={apiKey:id==='openai-work'?'sk-offline-fixture':'mock.'+claim+'.mock',transport:'sse',maxRetries:0,
     fetch:async(input,init)=>{
       const req=new Request(input,init);
       const bytes=Buffer.from(await req.arrayBuffer());
       observed=JSON.parse((req.headers.get("content-encoding")==="zstd"?zstdDecompressSync(bytes):bytes).toString());
       return new Response('{"error":{"message":"offline test ends at transport"}}',{status:400,headers:{'content-type':'application/json'}});
     }};
   const result=await p.streamSimple(fast,{messages:[]},opts).result();
   assert.equal(observed?.model,fast.id.slice(0,-5),id+': '+result.errorMessage);
   assert.equal(observed.service_tier,'priority');
 }
});
test('auth failures propagate from the chosen slot; no other stream runs',()=>{
 const h=harness(),called=[];const m={id:'g',name:'G',api:'openai-codex-responses'};
 const bad=model=>{called.push(model.provider);throw Error('not signed in')};
 registerAccounts(h.pi,[()=>({id:'openai-codex',auth:{},getModels:()=>[m],getAllModels:()=>[m],stream:bad,streamSimple:bad})],'work');
 const work=h.providers[1];assert.throws(()=>work.streamSimple(work.getModels()[1],{},{}),/not signed in/);assert.deepEqual(called,['openai-codex-work']);
 assert.deepEqual(percentages({'x-codex-secondary-used-percent':'101'}),[]);
});
