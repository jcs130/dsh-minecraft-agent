import test from'node:test';import assert from'node:assert/strict';import{createRequire}from'node:module';import{resolve}from'node:path';import{pathToFileURL}from'node:url';
import{AppendOnlyFactsContext}from'../src/harness-context.mjs';
const req=createRequire(resolve(process.env.DSH_RUNTIME??'.','package.json'));
const {Session}=await import(pathToFileURL(req.resolve('@deepseek-ai/dsh-session')));
const {createUserMessage}=await import(pathToFileURL(req.resolve('@deepseek-ai/dsh-llm')));
const core=await import(process.env.MC_FACT_UPDATES_MODULE??'agent-mc-world/client');
const options={skip:typeof core.FactUpdateStream!=='function'};
const fixture=()=>{
 const hooks=new Map();let context,facts={run:'one',at:'first',health:20,inventory:[{item:'bread',count:2}],reference:'stable skill guidance '.repeat(150)};
 const ctx={on:(name,fn)=>hooks.set(name,fn),systemPrompt:{context:value=>context=value}};
 let retires=0;const presentation=new AppendOnlyFactsContext({core,facts:()=>facts,retire:async()=>{retires++;return 2;}});
 presentation.install(ctx);const session=Session.create('original');
 const admit=text=>{const event=session.append('user/message',createUserMessage({content:[{type:'text',text}],source:{kind:'runtime-context',form:'snapshot',sections:[{name:context.name,text}]}}),{surfaceOp:'append'});hooks.get('session/event')(session,event);return event;};
 return{hooks,ctx,session,presentation,admit,text:()=>context.text(),facts:()=>facts,set:value=>facts=value,retires:()=>retires};
};
test('native history stays append-only while all changed game facts remain reconstructable',options,async()=>{
 const f=fixture();await f.presentation.prepare({});const initial=f.admit(f.text());
 let reconstructed=core.applyFactUpdate(null,JSON.parse(initial.data.content[0].text));
 const replaceGeneration=f.session.surface.replaceGeneration;
 for(let i=0;i<48;i++){
  const prior=f.session.deriveMessages().map(JSON.stringify);
  f.set({...f.facts(),at:String(i),health:i%11===0?null:20,position:[i,64,0],inventory:i%8?[{item:'bread',count:2}]:[]});
  await f.presentation.prepare({});const event=f.admit(f.text());
  reconstructed=core.applyFactUpdate(reconstructed,JSON.parse(event.data.content[0].text));
  const {at,...expected}=f.facts();assert.deepEqual(reconstructed.values,expected);
  assert.deepEqual(f.session.deriveMessages().slice(0,prior.length).map(JSON.stringify),prior);
 }
 assert.equal(f.session.surface.replaceGeneration,replaceGeneration);assert.equal(f.retires(),1);
 assert.equal(f.presentation.snapshot().fault,null);assert.equal(f.presentation.snapshot().sizeSamples,49);
 assert.ok(f.presentation.snapshot().sentBytes<f.presentation.snapshot().originalBytes*.25);
});
test('unadmitted previews do not become model-visible baselines or count as transmitted updates',options,()=>{
 const f=fixture();f.text();f.set({...f.facts(),health:12});f.text();f.set({...f.facts(),health:5});
 const admitted=f.admit(f.text());assert.equal(JSON.parse(admitted.data.content[0].text).kind,'snapshot');
 assert.equal(f.presentation.snapshot().snapshots,1);assert.equal(f.presentation.snapshot().patches,0);
 assert.deepEqual(JSON.parse(f.text()).values,{});
});
test('native successful compaction resets the baseline and preserves presentation accounting',options,()=>{
 const f=fixture();f.admit(f.text());f.set({...f.facts(),health:3});f.admit(f.text());
 f.hooks.get('session/event')(f.session,{type:'compaction/end',data:{}});
 const frame=JSON.parse(f.text());assert.equal(frame.kind,'snapshot');assert.equal(frame.values.health,3);
 f.admit(JSON.stringify(frame));assert.equal(f.presentation.snapshot().resets,1);assert.equal(f.presentation.snapshot().snapshots,2);
});
test('failed native compaction does not invalidate the intact fact baseline',options,()=>{
 const f=fixture();f.admit(f.text());
 f.hooks.get('session/event')(f.session,{type:'compaction/end',data:{error:{code:'MAX_TOKENS'}}});
 assert.equal(JSON.parse(f.text()).kind,'patch');assert.equal(f.presentation.snapshot().resets,0);
});
test('broken admission fails before dispatch instead of treating unknown state as current',options,async()=>{
 const f=fixture();const bad=JSON.parse(f.text());bad.revision='corrupted';f.admit(JSON.stringify(bad));
 let dispatched=false;await assert.rejects(f.hooks.get('agent/request')({},async()=>{dispatched=true;}),/inconsistent baseline/);
 assert.equal(dispatched,false);assert.equal(f.presentation.snapshot().snapshots,0);
});

import {projectGameFacts} from '../src/harness-context.mjs'
import {survivalHint} from '../src/harness-budget.mjs'
const sampleTime=1800000000000
function liveFacts(){
 return {
  world:{schema:'agent-mc-world-identity/v1',key:'fixture:level',uuid:null,instanceId:null,revision:3,source:'vanilla-respawn',dimensionType:'minecraft:overworld'},
  decisionStability:{sampledAtMs:sampleTime,food:11,health:7,route:{generation:2}},
  decision:{sampledAtMs:sampleTime,state:{connection:{ready:true},health:7,food:11}},
  performanceActivity:{observedAt:sampleTime-4},
  options:{schema:'minecraft-options/v1',options:[{id:'core.revisit-challenge',support:'unknown',
    evidence:['Previous attempt','Known risk in this world'],source:{kind:'core',reference:'death-history',observedAt:new Date(sampleTime-40000).toISOString()}}]}
 }
}
test('a native decision snapshot exposes vitals and historical SDK evidence missing from the compact index',()=>{
 const raw=liveFacts(),small=Object.freeze({options:'index'}),copy=structuredClone(raw)
 const v=projectGameFacts(raw,()=>small,'one',sampleTime+40)
 assert.equal(v.health,7);assert.match(survivalHint(v),/11\/20/)
 assert.equal(v.worldKey,'fixture:level');assert.equal(v.dimension,undefined)
 assert.equal(v.dshChallengeHistory.historical,true);assert.equal(v.dshChallengeHistory.evidence.length,2)
 assert.equal(v.dshChallengeHistory.source,'death-history')
 assert.deepEqual(raw,copy)
 const future=projectGameFacts(raw,()=>({food:null,health:17,deathHistory:null}),'one',sampleTime)
 assert.equal(future.food,null);assert.equal(future.health,17);assert(!future.dshChallengeHistory)
 for(const change of [
   x=>x.world.key=null,x=>x.world.source='unknown',x=>x.decision.state.connection.ready=false,
   x=>x.decision.state.health=1,x=>x.decisionStability.sampledAtMs++,x=>x.decisionStability.food=200
 ]){
    const x=liveFacts();change(x)
    const y=projectGameFacts(x,()=>small,'one',sampleTime)
    assert.equal(y.food,undefined);assert(!y.dshChallengeHistory)
 }
 for(const change of [x=>x.source.kind='player',x=>x.source.reference='unknown',x=>x.source.observedAt='old',
   x=>x.evidence=['x'.repeat(301)],x=>x.source.observedAt=new Date(sampleTime+5).toISOString()]){
   const x=liveFacts();change(x.options.options[0])
   assert(!projectGameFacts(x,()=>small,'one',sampleTime).dshChallengeHistory)
 }
 assert(!projectGameFacts(raw,()=>small,'one',sampleTime+5000).food)
})
test('same-dimension level changes, uncertain world and reconnect start a fresh SDK chain only on admission',options,()=>{
 const f=fixture(),x=liveFacts()
 function preview(){f.set(projectGameFacts(x,()=>({options:'index'}),'same-run',sampleTime));return JSON.parse(f.text())}
 f.admit(JSON.stringify(preview()))
 assert.equal(preview().kind,'patch')
 x.world.key='fixture:other'
 assert.equal(preview().kind,'snapshot')
 x.world.key='fixture:level'
 assert.equal(preview().kind,'patch','an abandoned read keeps the admitted baseline')
 x.world.key='fixture:other'
 const b=preview();f.admit(JSON.stringify(b))
 assert.equal(b.kind,'snapshot');assert.equal(b.baseRevision,null);assert.equal(b.values.worldKey,'fixture:other')
 assert.equal(preview().kind,'patch')
 x.decisionStability.route.generation++
 assert.equal(preview().kind,'snapshot')
 f.admit(JSON.stringify(preview()))
 x.world.key=null
 const lost=preview()
 assert.equal(lost.kind,'snapshot');assert(!lost.values.worldKey&&!lost.values.dshChallengeHistory)
 f.admit(JSON.stringify(lost))
 x.world.key='fixture:other'
 assert.equal(preview().kind,'snapshot')
})


test('currentFacts borrows only missing fields from the identical authenticated SDK worker sample',()=>{
 const raw=liveFacts(), id=['realm','self']
 raw.decisionStability.identity=id
 const {decision,options,...base}=structuredClone(raw)
 base.run='run'
 const compact=s=>{assert(!s.decision&&!s.options);return {options:'index'}}
 const project=read=>projectGameFacts(base,compact,'run',sampleTime+10,read)
 const status={run:'run',phase:'started',connection:{ready:true},facts:raw}
 const out=project(()=>status)
 assert.equal(out.health,7);assert.equal(out.food,11)
 assert.equal(out.dshChallengeHistory.evidence.length,2)
 for(const mutate of [
   s=>s.connection.ready=false,s=>s.run='other',s=>s.phase='stopped',s=>s.facts.world.uuid='other',
   s=>s.facts.world.revision++,s=>s.facts.world.key='other',s=>s.facts.world.instanceId='other',
   s=>s.facts.decisionStability.identity[1]='other',s=>s.facts.decisionStability.route.generation++,
   s=>s.facts.decisionStability.sampledAtMs++,s=>s.facts.decisionStability.health--,s=>s.facts.decisionStability.food++,
 ]){
   const changed=structuredClone(status)
   mutate(changed)
   assert(!project(()=>changed).dshChallengeHistory)
 }
 assert(!project(()=>{throw Error('offline')}).dshChallengeHistory)
 assert(!projectGameFacts({...base,decision:null},()=>({}),'run',sampleTime+10,()=>status).dshChallengeHistory)
 assert(!projectGameFacts({...base,options:null},()=>({}),'run',sampleTime+10,()=>status).dshChallengeHistory)
 assert(!projectGameFacts(base,()=>({deathHistory:null}),'run',sampleTime+10,()=>status).dshChallengeHistory)
 assert.deepEqual(base.decisionStability.identity,id)
 assert(!base.options&&!base.decision)
})
import {installActionScope} from '../src/harness-context.mjs'
test('a delayed proposal cannot cross respawn, transfer or reconnection, even with the same dimension',async()=>{
 const events=new Map(),session={id:'fixture'},agent={session},life=(episodeId,phase='alive')=>({key:'deathLifecycle',text:JSON.stringify({episodeId,phase})})
 let guard,frame
 const ctx={on:(k,fn)=>events.set(k,fn),tools:{guard:fn=>guard=fn}}
 const read=()=>frame
 installActionScope(ctx,{sessionId:session.id,specs:[{name:'mymc_do'},{name:'mc_command'},
   {name:'mc_memory'},{name:'mymc_observe',annotations:{readOnlyHint:true}},{name:'mc_stop'},
   {name:'mymc_query_receipt'},{name:'mymc_connection'}],read})
 const proposal=(name='mymc_do')=>({name,agent})
 const check=(exec=proposal())=>events.get('tools/pre-execute')(exec,async()=>({kind:'allow'}))
 for(const mutate of [
   f=>f.facts.parts=[life('next')], f=>f.facts.parts=[life('a','dead')], f=>f.facts.parts=[],
   f=>f.facts.parts.push(life('other')),f=>f.facts.parts[0].text='invalid', f=>f.ready=false,
   f=>f.facts.world.revision++, f=>f.facts.world.key='realm:other', f=>f.execution.generation++,
   f=>f.facts.decisionStability.route.generation++, f=>f.execution.run='other', f=>f.goal.revision++,
   f=>f.facts.decisionStability.identity[1]='other',
 ]){
   frame={ready:true,execution:{run:'same',phase:'started',generation:8},goal:{id:'g',revision:2},facts:liveFacts()}
   frame.facts.parts=[life('a')]
   frame.facts.decisionStability.identity=['realm','one']
   events.get('session/event')(session,{type:'step/start'})
   frame.facts.decisionStability.sampledAtMs++
   assert.equal((await check()).kind,'allow')
   assert.equal(guard(proposal()),undefined)
   mutate(frame)
   events.get('session/event')({id:'other'},{type:'step/start'})
   assert.equal((await check()).info.code,'MC_BODY_SCOPE_CHANGED')
   assert.match(guard(proposal('mc_command')),/未交给游戏/)
   for(const tool of ['mymc_query_receipt','mc_stop','mymc_observe','mymc_connection','dsh_history'])
     assert.equal((await check(proposal(tool))).kind,'allow')
   assert.equal(guard({...proposal(),agent:{session:{id:'other'}}}),undefined)
 }
 frame.facts.parts=[life('next')]
 events.get('session/event')(session,{type:'step/start'})
 assert.equal((await check()).kind,'allow')
})
