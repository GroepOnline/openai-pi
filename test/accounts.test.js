import { zstdDecompressSync } from 'node:zlib';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import activate,{registerAccounts,liveQuota,identity,footerText,parseProviderNames,formatProviderName} from '../index.js';

test('live quota stays on the account origin and rejects redirects',async()=>{
 const payload=Buffer.from(JSON.stringify({"https://api.openai.com/auth":{chatgpt_account_id:"fixture"}})).toString("base64url");
 const got=await liveQuota("mock."+payload+".mock",async(url,opts)=>{
   assert.equal(url,"https://chatgpt.com/backend-api/wham/usage");assert.equal(opts.redirect,"error");
   assert.equal(opts.headers.Authorization,"Bearer mock."+payload+".mock");
   assert.equal(opts.headers["ChatGPT-Account-Id"],"fixture");
   return {ok:true,json:async()=>({rate_limit:{primary_window:{used_percent:12}}})};
 });assert.deepEqual(got.lines,["primary: 12% used"]);
 await assert.rejects(liveQuota("invalid",()=>assert.fail("no request for malformed credentials")));
});
function harness() {
  const providers=[], removed=[], commands={},events={},bus=new Map();
  return {providers,removed,commands,events,pi:{events:{
    on:(key,handler)=>{bus.set(key,handler);return ()=>bus.delete(key)},
    emit:(key,data)=>bus.get(key)?.(data)
  },registerProvider:p=>providers.push(p),unregisterProvider:id=>removed.push(id),registerCommand:(n,c)=>{commands[n]=c},on:(n,c)=>{events[n]=c}}};
}
const claim=fields=>Buffer.from(JSON.stringify(fields)).toString("base64url");
const tokenFor=(email,plan='team')=>'mock.'+claim({"https://api.openai.com/auth":{chatgpt_account_id:"fixture",chatgpt_plan_type:plan},"https://api.openai.com/profile":{email}})+'.mock';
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
 await h.commands['codex-usage'].handler('',ctx);assert.match(ctx.message,/OpenAI API · red[\s\S]*API requests left: 42[\s\S]*OpenAI response headers/);assert.doesNotMatch(ctx.message,/never-log/);
 h.events.session_start();await normal.opts.onResponse({headers:{'x-codex-primary-used-percent':'55'}});
 await h.commands['codex-usage'].handler('',ctx);assert.doesNotMatch(ctx.message,/% used/);
 for(const [i,u] of [{input:1000,cacheRead:0,cacheWrite:0,output:50,reasoning:0},{input:200,cacheRead:800,cacheWrite:0,output:50,reasoning:20}].entries())
   h.events.message_end({message:{provider:red.id,usage:u}});
 h.events.message_end({message:{provider:'other',usage:{input:9999,cacheRead:0,output:0}}});
 await h.commands['codex-usage'].handler('',ctx);
 assert.match(ctx.message,/2 requests · 2,000 input · 100 output \(20 reasoning\) · 40% cached/);
 assert.doesNotMatch(ctx.message,/blue|no tokens|no login/);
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
test('identity names the account behind a slot and live windows carry size and reset',async()=>{
 const token=tokenFor("info@example.test");
 assert.deepEqual(identity(token),{account:"fixture",email:"info@example.test",plan:"team"});
 assert.equal(identity("not-a-token"),undefined);
 const lines=(await liveQuota(token,async()=>({ok:true,status:200,json:async()=>({rate_limit:{limit_reached:false,
   primary_window:{used_percent:0,limit_window_seconds:18000,reset_after_seconds:18000},
   secondary_window:{used_percent:16,limit_window_seconds:604800,reset_after_seconds:555012}}})}))).lines;
 assert.deepEqual(lines,["primary: 0% used, of 5h, resets in 5h","secondary: 16% used, of 7d, resets in 6d 10h"]);
 assert.equal(footerText({primary:{percent:0,size:"5h"},secondary:{percent:16,size:"7d"}}),"5h 0% · 7d 16%");
 const limited=(await liveQuota(token,async()=>({ok:true,status:200,json:async()=>({rate_limit_reached_type:"primary",rate_limit:{limit_reached:true}})}))).lines;
 assert.deepEqual(limited,["limit reached: primary"]);
 await assert.rejects(liveQuota(token,async()=>({ok:false,status:401,json:async()=>({})})),/HTTP 401/);
});
test('session start hides slots without their own login and labels the signed-in account',async()=>{
 const h=harness(),token=tokenFor("info@example.test"),model={id:'fixture',api:'openai-codex-responses',name:'Fixture'};
 const factory=()=>({id:'openai-codex',name:'OpenAI Codex',auth:{},getModels:()=>[model],getAllModels:()=>[model],stream:()=>{},streamSimple:()=>{}});
 registerAccounts(h.pi,[factory],'work,studio');
 const ctx={modelRegistry:{
   getProviderAuthStatus:id=>({configured:id!=='openai-codex-studio'}),
   getApiKeyForProvider:async id=>id==='openai-codex-studio'?undefined:token}};
 const usage={ui:{notify:m=>{usage.message=m}},model:undefined};
 await h.events.session_start({},ctx);
 assert.deepEqual(h.removed,['openai-codex-studio']);
 assert.equal(h.providers.filter(p=>p.id==='openai-codex-work').at(-1).name,'info@example.test');
 assert.equal(h.providers.filter(p=>p.id==='openai-codex').at(-1).name,'info@example.test');
 await h.commands['codex-usage'].handler('all',usage);
 assert.match(usage.message,/OpenAI Codex · work · team/);
 assert.doesNotMatch(usage.message,/studio|info@example/);
});
test('live usage reads only the selected Codex account and gives provenance',async()=>{
 const h=harness();await activate(h.pi);
 const real=globalThis.fetch;
 globalThis.fetch=async()=>({ok:true,status:200,json:async()=>({rate_limit:{primary_window:{used_percent:7}}})});
 try{
   const lookups=[];
   const ctx={model:{provider:'openai-codex-work',api:'openai-codex-responses'},ui:{notify:m=>{ctx.message=m}},
     modelRegistry:{getProviderAuthStatus:()=>({configured:true}),
       getApiKeyForProvider:async id=>{lookups.push(id);return tokenFor('info@example.test')}}};
   await Promise.all([h.commands['codex-usage'].handler('live',ctx),h.commands['codex-usage'].handler('live',ctx)]);
   assert.deepEqual(lookups,['openai-codex-work']);
   assert.match(ctx.message,/OpenAI Codex · work · team[\s\S]*93% left[\s\S]*Source: OpenAI subscription/);
   assert.doesNotMatch(ctx.message,/personal|info@example/);
   ctx.model.provider='openai';
   await h.commands['codex-usage'].handler('live',ctx);
   assert.equal(lookups.length,1);
   assert.match(ctx.message,/API limits come from response headers/);
 }finally{globalThis.fetch=real;}
});
test('the footer status follows the selected account and stays plain text for Wishcraft',async()=>{
 const h=harness(),model={id:'fixture',api:'openai-codex-responses',name:'Fixture'},token=tokenFor('info@example.test');
 const stream=(_m,_c,opts)=>({opts});
 const factory=()=>({id:'openai-codex',name:'OpenAI Codex',auth:{},getModels:()=>[model],getAllModels:()=>[model],stream,streamSimple:stream});
 registerAccounts(h.pi,[factory],'work');
 const statuses={};
 const ctx={model:{...model,provider:'openai-codex-work'},ui:{notify:()=>{},setStatus:(key,value)=>{statuses[key]=value}},
   modelRegistry:{getProviderAuthStatus:()=>({configured:true}),getApiKeyForProvider:async()=>token}};
 const real=globalThis.fetch;
 globalThis.fetch=async()=>({ok:true,status:200,json:async()=>({rate_limit:{
   primary_window:{used_percent:0,limit_window_seconds:18000},secondary_window:{used_percent:16,limit_window_seconds:604800}}})});
 try{
   await h.events.session_start({},ctx);
   await h.commands['codex-usage'].handler('live',ctx);
   assert.equal(statuses.codex,'Codex work · 5h 100% left · 7d 84% left');
   let card;
   const off=h.pi.events.on("pi-control:provider-card",data=>{card=data});
   h.pi.events.emit("pi-control:provider-card:request");
   assert.equal(card.provider,"openai-codex-work");
   assert.match(card.lines.join("\n"),/5h .*100% left[\s\S]*OpenAI subscription/);
   assert.doesNotMatch(JSON.stringify(card),/info@example/);
   off();
   const work=h.providers.filter(p=>p.id==='openai-codex-work').at(-1);
   const call=work.stream(ctx.model,{},{});
   await call.opts.onResponse({headers:{'x-codex-primary-used-percent':'5','x-codex-secondary-used-percent':'31'}});
   h.events.message_end({message:{provider:'openai-codex-work'}},ctx);
   assert.equal(statuses.codex,'Codex work · Short 95% left · Long 69% left');
   h.events.model_select({}, {...ctx, model:{provider:'openai',api:'openai-responses'}});
   assert.equal(statuses.codex,undefined);
   assert.doesNotMatch(String(statuses.codex),/[\u001b[]/);
 }finally{globalThis.fetch=real;}
});
test('auth failures propagate from the chosen slot; no other stream runs',()=>{
 const h=harness(),called=[];const m={id:'g',name:'G',api:'openai-codex-responses'};
 const bad=model=>{called.push(model.provider);throw Error('not signed in')};
 registerAccounts(h.pi,[()=>({id:'openai-codex',auth:{},getModels:()=>[m],getAllModels:()=>[m],stream:bad,streamSimple:bad})],'work');
 const work=h.providers[1];assert.throws(()=>work.streamSimple(work.getModels()[1],{},{}),/not signed in/);assert.deepEqual(called,['openai-codex-work']);

});

test('provider name defaults to linked account email and supports env, template, and /codex-name overrides',async()=>{
 const h=harness(),model={id:'fixture',api:'openai-codex-responses',name:'Fixture'};
 const factory=()=>({id:'openai-codex',name:'OpenAI Codex',auth:{oauth:{name:'OpenAI Codex',login:()=>{}}},getModels:()=>[model],getAllModels:()=>[model],stream:()=>{},streamSimple:()=>{}});
 registerAccounts(h.pi,[factory],'work,personal',{
   providerNames:'openai-codex-personal=Privé,info@example.test=ChefGroep Team',
 });
 assert.equal(h.providers.find(p=>p.id==='openai-codex-personal').name,'Privé');
 assert.equal(h.providers.find(p=>p.id==='openai-codex-personal').auth.oauth.name,'Privé');
 const ctx={
   model:{...model,provider:'openai-codex'},
   ui:{notify:m=>{ctx.message=m}},
   modelRegistry:{
     getProviderAuthStatus:()=>({configured:true}),
     getApiKeyForProvider:async id=>id==='openai-codex'?tokenFor('joep@example.test','plus'):id==='openai-codex-work'?tokenFor('info@example.test','team'):tokenFor('priv@example.test','plus')
   }
 };
 await h.events.session_start({},ctx);
 assert.equal(h.providers.filter(p=>p.id==='openai-codex').at(-1).name,'joep@example.test');
 assert.equal(h.providers.filter(p=>p.id==='openai-codex').at(-1).auth.oauth.name,'joep@example.test');
 assert.equal(h.providers.filter(p=>p.id==='openai-codex-work').at(-1).name,'ChefGroep Team');
 assert.equal(h.providers.filter(p=>p.id==='openai-codex-personal').at(-1).name,'Privé');
 await h.commands['codex-name'].handler('Mijn Codex',ctx);
 assert.equal(h.providers.filter(p=>p.id==='openai-codex').at(-1).name,'Mijn Codex');
 await h.commands['codex-name'].handler('work Klant A',ctx);
 assert.equal(h.providers.filter(p=>p.id==='openai-codex-work').at(-1).name,'Klant A');
 await h.commands['codex-name'].handler('reset',ctx);
 assert.equal(h.providers.filter(p=>p.id==='openai-codex').at(-1).name,'joep@example.test');
 await h.commands['codex-name'].handler('work reset',ctx);
 assert.equal(h.providers.filter(p=>p.id==='openai-codex-work').at(-1).name,'ChefGroep Team');
});
test('provider name format template and JSON map work cleanly',async()=>{
 assert.deepEqual([...parseProviderNames('{"openai-codex":"Main","A@B.TEST":"Alpha"}').entries()],[['openai-codex','Main'],['a@b.test','Alpha']]);
 assert.throws(()=>parseProviderNames('{bad-json'),/OPENAI_PI_PROVIDER_NAMES/);
 assert.equal(formatProviderName('{email} ({plan})',{email:'a@b.test',plan:'team'}),'a@b.test (team)');
 const h=harness(),model={id:'fixture',api:'openai-codex-responses',name:'Fixture'};
 const factory=()=>({id:'openai-codex',name:'OpenAI Codex',auth:{},getModels:()=>[model],getAllModels:()=>[model],stream:()=>{},streamSimple:()=>{}});
 registerAccounts(h.pi,[factory],'work',{providerNameFormat:'{slot}: {email} ({plan})'});
 const ctx={modelRegistry:{getProviderAuthStatus:()=>({configured:true}),getApiKeyForProvider:async()=>tokenFor('info@example.test','team')}};
 await h.events.session_start({},ctx);
 assert.equal(h.providers.filter(p=>p.id==='openai-codex-work').at(-1).name,'work: info@example.test (team)');
});

test('custom provider names and format persist across restarts via configPath',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'openai-pi-cfg-'));
 const configPath=join(dir,'openai-pi.json');
 const model={id:'fixture',api:'openai-codex-responses',name:'Fixture'};
 const factory=()=>({id:'openai-codex',name:'OpenAI Codex',auth:{oauth:{name:'OpenAI Codex',login:()=>{/* empty */}}},getModels:()=>[model],getAllModels:()=>[model],stream:()=>{},streamSimple:()=>{}});
 const h1=harness();
 registerAccounts(h1.pi,[factory],'work',{configPath});
 const ctx1={model:{...model,provider:'openai-codex'},ui:{notify:m=>{ctx1.message=m}},modelRegistry:{getProviderAuthStatus:()=>({configured:true}),getApiKeyForProvider:async()=>tokenFor('joep@example.test','plus')}};
 await h1.events.session_start({},ctx1);
 await h1.commands['codex-name'].handler('ChefGroep Main',ctx1);
 await h1.commands['codex-name'].handler('format {email} [{plan}]',ctx1);
 await h1.commands['codex-name'].handler('list',ctx1);
 assert.match(ctx1.message,/openai-codex → ChefGroep Main \(custom\)/);
 // New process / restart picks up persisted name and format
 const h2=harness();
 registerAccounts(h2.pi,[factory],'work',{configPath});
 const ctx2={model:{...model,provider:'openai-codex'},ui:{notify:m=>{ctx2.message=m}},modelRegistry:{getProviderAuthStatus:()=>({configured:true}),getApiKeyForProvider:async id=>id==='openai-codex'?tokenFor('joep@example.test','plus'):tokenFor('work@example.test','team')}};
 await h2.events.session_start({},ctx2);
 assert.equal(h2.providers.filter(p=>p.id==='openai-codex').at(-1).name,'ChefGroep Main');
 assert.equal(h2.providers.filter(p=>p.id==='openai-codex-work').at(-1).name,'work@example.test [team]');
});

test('/codex-accounts refreshes newly signed-in slots live, flags duplicates, and ranks headroom',async()=>{
 const h=harness(),model={id:'fixture',api:'openai-codex-responses',name:'Fixture'};
 const stream=(_m,_c,opts)=>({opts});
 const factory=()=>({id:'openai-codex',name:'OpenAI Codex',auth:{},getModels:()=>[model],getAllModels:()=>[model],stream,streamSimple:stream});
 registerAccounts(h.pi,[factory],'work,studio');
 let studioSignedIn=false;
 const dupeToken='mock.'+claim({"https://api.openai.com/auth":{chatgpt_account_id:"acct-same",chatgpt_plan_type:"team"},"https://api.openai.com/profile":{email:"same@example.test"}})+'.mock';
 const otherToken='mock.'+claim({"https://api.openai.com/auth":{chatgpt_account_id:"acct-other",chatgpt_plan_type:"plus"},"https://api.openai.com/profile":{email:"other@example.test"}})+'.mock';
 const ctx={model:{...model,provider:'openai-codex'},ui:{notify:m=>{ctx.message=m},setStatus:()=>{/* empty */}},modelRegistry:{
   getProviderAuthStatus:id=>({configured:id!=='openai-codex-studio'||studioSignedIn}),
   getApiKeyForProvider:async id=>id==='openai-codex-studio'?(studioSignedIn?otherToken:undefined):dupeToken
 }};
 await h.events.session_start({},ctx);
 assert.deepEqual(h.removed,['openai-codex-studio']);
 // Sign in studio live and run /codex-accounts without restarting Pi
 studioSignedIn=true;
 const work=h.providers.filter(p=>p.id==='openai-codex-work').at(-1);
 const studio=h.providers.filter(p=>p.id==='openai-codex-studio').at(-1);
 await work.stream(model,{},{}).opts.onResponse({headers:{'x-codex-primary-used-percent':'85','x-codex-secondary-used-percent':'40'}});
 await studio.stream(model,{},{}).opts.onResponse({headers:{'x-codex-primary-used-percent':'10','x-codex-secondary-used-percent':'20'}});
 await h.commands['codex-accounts'].handler('',ctx);
 assert.equal(h.providers.filter(p=>p.id==='openai-codex-studio').at(-1).name,'other@example.test');
 assert.match(ctx.message,/Duplicate account login: openai-codex, openai-codex-work/);
 assert.match(ctx.message,/Most headroom: other@example\.test \(openai-codex-studio, max 20% used\)/);
});

test('footerText surfaces LIMIT and reset time cleanly without ANSI or brackets',()=>{
 const now=1797156540*1000;
 assert.equal(footerText({primary:{percent:100,size:'5h',resetAt:1797160140},secondary:{percent:16,size:'7d'}},{now}),'5h 100% · 7d 16% · LIMIT resets in 1h');
 assert.equal(footerText({limitReached:true},{now}),'LIMIT');
 assert.doesNotMatch(footerText({primary:{percent:100,size:'5h',resetAt:1797160140}},{now}),/[\u001b[]/);
});
