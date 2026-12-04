import { zstdDecompressSync } from 'node:zlib';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import activate,{registerAccounts,percentages,liveQuota,supportedSpeeds} from '../index.js';

test('live quota stays on the account origin and rejects redirects',async()=>{
 const payload=Buffer.from(JSON.stringify({"https://api.openai.com/auth":{chatgpt_account_id:"fixture"}})).toString("base64url");
 const got=await liveQuota("mock."+payload+".mock",async(url,opts)=>{
   assert.equal(url,"https://chatgpt.com/backend-api/wham/usage");assert.equal(opts.redirect,"error");
   assert.equal(opts.headers.Authorization,"Bearer mock."+payload+".mock");
   assert.equal(opts.headers["ChatGPT-Account-Id"],"fixture");
   return {ok:true,json:async()=>({rate_limit:{primary_window:{used_percent:12,reset_after_seconds:120,limit_window_seconds:18000}}})};
 });assert.deepEqual(got,["primary: 12% used (300m window, reset in 120s)"]);
 await assert.rejects(liveQuota("invalid",()=>assert.fail("no request for malformed credentials")));
 assert.deepEqual(percentages({'x-codex-secondary-used-percent':'101'}),[]);
});
function harness() {
 const providers=[], commands={},events={};
 return {providers,commands,events,pi:{registerProvider:p=>providers.push(p),registerCommand:(n,c)=>{commands[n]=c},on:(n,c)=>{events[n]=c}}};
}
const fixture={id:'gpt-6.2-sol',api:'openai-responses',name:'Sol'};
const terra={id:'gpt-6.1-terra',api:'openai-responses',name:'Terra'};
const unknown={id:'unknown',api:'openai-responses',name:'Unknown'};
const stream=(m,_c,opts)=>({m,opts});
function factory(models, id='openai') {
 return ()=>({id,name:'OpenAI',auth:{},getModels:()=>models,getAllModels:()=>models,stream,streamSimple:stream});
}
function context(model) {
 const ctx={model,ui:{notify:m=>{ctx.message=m}}}; return ctx;
}
test('native catalog keeps non-chat operations and named accounts',async()=>{
 const h=harness(); activate(h.pi);
 for (const id of ['openai','openai-codex']) {
   for (const key of [id,id+'-personal',id+'-work']) {
     const provider=h.providers.find(p=>p.id===key);
     if (id === 'openai' && key !== id) assert.equal(provider.auth.oauth,undefined);
     else assert.equal(typeof provider.auth.oauth.login,'function');
     assert.ok(provider.getModels().some(m=>m.id.endsWith('-fast')));
     assert.ok(provider.getModels().every(m=>m.provider===key));
   }
 }
 const native=h.providers.find(p=>p.id==='openai');
 assert.ok(native.getAllModels().some(m=>m.type==='classifier'));
 const slot=h.providers.find(p=>p.id==='openai-work');
 assert.equal(await slot.auth.apiKey.resolve({credential:undefined,ctx:{env:()=>assert.fail('native key fallback')}}),undefined);
});
test('capabilities require both a supported model and explicit Ultrafast provider opt-in',()=>{
 const h=harness(), models=[fixture,terra,unknown], policy={ultrafast:new Set(['openai-red']),standardOnly:new Set(['openai-blue'])};
 registerAccounts(h.pi,[factory(models)],'red,blue',policy); const [native,red,blue]=h.providers;
 const ids=p=>p.getModels().map(m=>m.id);
 assert.ok(ids(red).includes(fixture.id+'-ultrafast'));
 assert.ok(!ids(red).includes(terra.id+'-ultrafast'));
 assert.ok(!ids(native).includes(fixture.id+'-ultrafast'));
 assert.ok(!ids(blue).includes(fixture.id+'-fast'));
 assert.ok(!ids(red).includes(unknown.id+'-fast'));
 assert.throws(()=>blue.stream(fixture,{}, {serviceTier:'priority'}),/not enabled/);
 assert.throws(()=>native.stream(fixture,{}, {serviceTier:'ultrafast'}),/not enabled/);
 assert.throws(()=>red.stream(terra,{}, {serviceTier:'ultrafast'}),/not enabled/);
 assert.deepEqual(supportedSpeeds(unknown,red.id,policy),['default','auto']);
 models.push({id:'gpt-6.2-astra',api:'openai-responses',name:'Astra'});
 assert.ok(ids(red).includes('gpt-6.2-astra-ultrafast'));
 models.splice(0,1);
 assert.ok(!ids(red).includes(fixture.id+'-fast'));
 assert.throws(()=>red.stream({...fixture,id:fixture.id+'-fast'},{}),/no longer available/);
});
test('both stream paths map aliases, enforce payload, preserve callbacks and isolate model overrides',async()=>{
 const h=harness(); registerAccounts(h.pi,[factory([fixture,terra])],'red,blue'); const [native,red,blue]=h.providers;
 const ctx=context(red.getModels().find(m=>m.id===fixture.id));
 for(const fn of ['stream','streamSimple']){
   const fast=red[fn](red.getModels().find(m=>m.id===fixture.id+'-fast'),{},{onPayload:async p=>({...p,model:'other',service_tier:'ultrafast',custom:true})});
   assert.equal(fast.m.id,fixture.id);assert.equal(fast.opts.serviceTier,'priority');
   assert.deepEqual(await fast.opts.onPayload({model:fixture.id}),{model:fixture.id,service_tier:'priority',custom:true});
   const standard=red[fn](ctx.model,{},{});assert.equal(standard.opts.serviceTier,'default');
   assert.equal((await standard.opts.onPayload({})).service_tier,'default');
 }
 await h.commands['codex-fast'].handler('on',ctx);
 const normal=red.stream(ctx.model,{},{});
 assert.equal(normal.opts.serviceTier,'priority');
 assert.equal(red.stream(terra,{},{}).opts.serviceTier,'default');
 assert.equal(blue.stream(fixture,{},{}).opts.serviceTier,'default');
 assert.equal(native.stream(fixture,{},{}).opts.serviceTier,'default');
 await normal.opts.onResponse({headers:{'x-ratelimit-remaining-requests':'42','x-codex-secondary-used-percent':'29','private':'never-log'}});
 await normal.opts.onProviderStreamEvent({type:'response.completed',response:{service_tier:'default'}});
 await h.commands['openai-speed'].handler('status',ctx);
 assert.match(ctx.message,/requested priority, provider reported default/);
 await h.commands['codex-usage'].handler('',ctx);assert.match(ctx.message,/openai-red: .*secondary: 29% used, requests remaining: 42/);assert.doesNotMatch(ctx.message,/never-log/);
 h.events.session_start();await normal.opts.onResponse({headers:{'x-codex-primary-used-percent':'55'}});
 await normal.opts.onProviderStreamEvent({type:'response.completed',response:{service_tier:'fast'}});
 await h.commands['codex-usage'].handler('',ctx);assert.doesNotMatch(ctx.message,/% used/);
 await h.commands['openai-speed'].handler('status',ctx);assert.match(ctx.message,/No terminal tier observation/);
 await h.commands['openai-speed'].handler('auto',ctx);
 assert.equal(red.stream(ctx.model,{},{}).opts.serviceTier,'auto');
});
test('native alias collision is not rewritten, and speed aliases override commands',async()=>{
 const h=harness();const collision={...fixture,id:fixture.id+'-fast'};
 registerAccounts(h.pi,[factory([fixture,collision])],'red');const red=h.providers[1];
 assert.equal(red.getModels().filter(m=>m.id===collision.id).length,1);
 assert.equal(red.stream(collision,{}).m.id,collision.id);
 const other=harness();registerAccounts(other.pi,[factory([fixture])],'red');const p=other.providers[1];
 const ctx=context(p.getModels().find(m=>m.id.endsWith('-fast')));
 await other.commands['codex-fast'].handler('off',ctx);
 assert.match(ctx.message,/alias takes precedence/);
 assert.equal(p.stream(ctx.model,{}).opts.serviceTier,'priority');
});
test('real Pi SSE transports send original model and validated tiers without live credentials',async()=>{
 const h=harness();activate(h.pi);
 const claim=Buffer.from(JSON.stringify({"https://api.openai.com/auth":{chatgpt_account_id:"fixture"}})).toString("base64url");
 for (const id of ['openai-work','openai-codex-work']) {
   const p=h.providers.find(entry=>entry.id===id);
   const fast=p.getModels().find(m=>m.id==='gpt-6.2-sol-fast');
   assert.ok(fast,id);
   for(const [model,tier] of [[fast,'priority'],[p.getModels().find(m=>m.id==='gpt-6.2-sol'),'default']]){
     let observed;
     const opts={apiKey:id==='openai-work'?'sk-offline-fixture':'mock.'+claim+'.mock',transport:'sse',maxRetries:0,
       fetch:async(input,init)=>{
         const req=new Request(input,init);const bytes=Buffer.from(await req.arrayBuffer());
         observed=JSON.parse((req.headers.get("content-encoding")==="zstd"?zstdDecompressSync(bytes):bytes).toString());
         return new Response('{"error":{"message":"offline test ends at transport"}}',{status:400,headers:{'content-type':'application/json'}});
       }};
     const result=await p.streamSimple(model,{messages:[]},opts).result();
     assert.equal(observed?.model,'gpt-6.2-sol',id+': '+result.errorMessage);
     assert.equal(observed.service_tier,tier);
   }
 }
});
test('auth failures propagate from the chosen slot; no other stream runs',()=>{
 const h=harness(),called=[];const m={id:fixture.id,name:'Sol',api:'openai-codex-responses'};
 const bad=model=>{called.push(model.provider);throw Error('not signed in')};
 registerAccounts(h.pi,[()=>({id:'openai-codex',auth:{},getModels:()=>[m],getAllModels:()=>[m],stream:bad,streamSimple:bad})],'work');
 const work=h.providers[1];assert.throws(()=>work.streamSimple(work.getModels().find(m=>m.id.endsWith('-fast')),{},{}),/not signed in/);assert.deepEqual(called,['openai-codex-work']);
});
