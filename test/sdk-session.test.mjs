import test from 'node:test';
import assert from 'node:assert/strict';
import * as client from 'agent-mc-world/client';
import { createRequire } from 'node:module';
import { loadCoreAutonomy } from '../src/managed-core.mjs';
import { bodyAttention, CoreGoalAdvice, progressReadResult } from '../src/harness-autonomy.mjs';

const sdk = await loadCoreAutonomy();
const actual = sdk?.AutonomySession ? test : test.skip;
const move = { queue: 'append', steps: [{ skill: 'goto', at: [1, 1] }] };
const world = 'server:realm';
function series() {
  const execution = { protocol: 'agent-mc-execution-state/v1', scope: 'runtime-receipts',
    revision: 'f'.repeat(64), phase: 'started', run: 'host', generation: 1, activeCount: 0,
    detachedCount: 0, pendingCalls: 0, pendingTactics: 0 };
  const now = 1000;
  const frame = { execution, nowMs: now, ready: true,
    goal: { id: 'g', phase: 'active', objective: 'keep exploring', activation: 'armed', revision: 1 },
    facts: { world: { key: world }, decisionStability: { route: { generation: 1 }, sampledAtMs: now },
      performanceActivity: { mode: 'idle', observedAt: now, scopeId: 'scope' },
      liveQueue: { observedAt: now, running: null, hold: null, waiting: [] } } };
  const view = { stageId: 'job/first', progress: 0, target: 3,
    options: [{ id: 'alternative', kind: 'explore', available: true, value: 7 },
      { id: 'prepare', kind: 'prepare', available: true, value: 6 }] };
  const host = new CoreGoalAdvice(client, () => view, sdk);
  const sample = (...events) => {
    host.sample(frame, { events });
    return host.snapshot(frame);
  };
  const tick = time => {
    frame.nowMs = frame.facts.liveQueue.observedAt = frame.facts.decisionStability.sampledAtMs =
      frame.facts.performanceActivity.observedAt = time;
    return sample();
  };
  const trip = (id, start, end) => {
    const owner = host.capture(frame, 'mymc_do', move);
    host.observe(frame, 'mymc_do', move,
      { execution: { kind:'task', id, phase:'accepted', terminal:false } }, null, owner);
    const observedEffect = { schema:'agent-mc-observed-effect/v1', skill:'goto', dimension:world, status:'changed',
      changed:{ position:true }, before:{position:[start,64,0]}, after:{position:[end,64,0]}, goalVerified:false };
    return { type:'mymc.task', run:frame.execution.run, contextDelivery:'deliver', ts:new Date(frame.nowMs).toISOString(),
      execution: { id, phase:'completed', terminal:true, kind:'task', goalCompleted:false,
        evidence:{ steps:[{skill:'goto', outcome:'ok', observedEffect}] } } };
  };
  sample();
  return { host, frame, view, sample, tick, trip };
}
test('optional autonomy entry resolves against the installed SDK, never a fallback on resolution failure', async () => {
  const meta = createRequire(import.meta.url)('agent-mc-world/package.json');
  assert.equal(!!sdk, !!meta.exports['./autonomy']);
  assert.equal(await loadCoreAutonomy(() => ({ exports:{} })), undefined);
  const broken = Object.assign(() => ({ exports:{'./autonomy':'./missing.js'} }), {
    resolve() { throw Error('declared component not installed'); }
  });
  await assert.rejects(loadCoreAutonomy(broken), /declared component not installed/);
  assert.equal(series().host.capabilities().mode, sdk?.AutonomySession ? 'session' : client.ActivityPlanner ? 'planner' : 'legacy');
});

test('empty queue timestamps do not supply progress, only the SDK read revision is normalized', () => {
  const { frame } = series(), book = new client.ReadProgressBook({now:()=>frame.nowMs});
  const value = { structuredContent: { data: { protocol:'agent-mc/task-queue-read/v1',
    requestedId:null, current:frame.facts.liveQueue, last:{id:'real',phase:'completed'} } } };
  const read = n => book.observe({goalId:'g',run:'host',requestId:'call:'+n,
    spec:{ name:'mymc_queue',annotations:{readOnlyHint:true} },args:{},
    result:progressReadResult(value,frame.nowMs),execution:frame.execution});
  for (let i=0;i<5;i++) {
    frame.facts.liveQueue.observedAt = ++frame.nowMs;
    const result = read(i);
    assert.equal(result.newInformation, i===0);
    assert.equal(result.repetitive, i===4);
    assert.equal(value.structuredContent.data.current.observedAt, frame.nowMs);
  }
  value.structuredContent.data.last.phase='blocked';
  assert.equal(read(5).newInformation,true);
  for(const edit of [d=>d.requestedId='original', d=>d.current.running={id:1},
    d=>d.current.hold='paused',d=>d.current.waiting=[1],d=>d.current.observedAt+=10,
    d=>d.current.observedAt-=5001, d=>d.protocol='other']) {
    const changed=structuredClone(value); edit(changed.structuredContent.data);
    assert.equal(progressReadResult(changed,frame.nowMs),changed);
  }
});

test('a risk signal can explain a busy body without granting idle or overriding pending work', () => {
  const {frame,host} = series();
  frame.facts.performanceActivity.mode='busy';
  frame.facts.decisionStability.route.risks=['low-health'];
  assert.equal(bodyAttention(frame),'attention');
  assert.equal(host.idleBlocked(frame), true);
  for(const [reason,set] of [['unconfirmed',s=>s.facts.liveQueue.observedAt=1001],
    ['inventory',s=>s.facts.decisionStability.route.windowOpen=true],['hold',s=>s.facts.liveQueue.hold='safety'],
    ['environment',s=>s.facts.decisionStability.route.environment='water'],['task',s=>s.facts.liveQueue.running={id:1}],
    ['outstanding',s=>s.execution.pendingTactics=1],['outstanding',s=>s.barrier=true],
    ['outstanding',s=>s.facts.decisionStability.guards={nativePending:true}],
    ['unavailable',s=>s.ready=false]]) {
    const s=structuredClone(frame);set(s);assert.equal(bodyAttention(s),reason);
    assert.equal(host.idleBlocked(s)||!s.ready,true);
  }
});

actual('same SDK session sees a loop of completed moves without claiming objective progress', () => {
  const {host,sample,trip,tick,view}=series();
  const initial=trip('one',0,3);
  assert.equal(sample(initial,initial).arrival,'survey');
  tick(1001);sample(trip('two',3,6));
  tick(1002);
  const next=sample(trip('three',6,3));
  assert.equal(next.changeNeeded,'replan');
  assert.equal(next.activity.optionId,'prepare');
  assert.equal(host.stats().advanced,0);
  assert.equal(host.capabilities().routeReviews,3);
  assert.equal(host.capabilities().changes,1);
  assert.equal(host.stats().terminals,3);
  view.progress=1;
  assert.equal(tick(1012).activity.optionId,'goal');
  assert.equal(sample().changeNeeded,undefined);
  assert.equal(host.capabilities().changes,1);
});
actual('a foreign, lost, unknown or cross-world terminal cannot produce an arrival', () => {
  for (const edit of [(e,f)=>f.execution.generation++, (e,f)=>f.facts.world.key='other:world',
    (e,f)=>f.facts.world.key=undefined, e=>e.run='foreign', e=>e.contextDelivery='archive-only',
    e=>e.execution.evidence.steps[0].observedEffect.after.worldKey='other:world',
    e=>e.execution.evidence.steps[0].observedEffect.dimension='other:world',
    e=>e.execution.evidence.steps[0].decision={reason:'unknown-delivery'},
    e=>e.execution.evidence.steps[0].outcome='fail',e=>e.execution.terminal=false]) {
    const {host,trip,frame,sample}=series(), e=trip('id',1,8);
    edit(e,frame);
    assert.equal(sample(e)?.arrival,undefined);
    assert.equal(host.capabilities().routeReviews,0);
  }
});
actual('session uses SDK ReadStreak on distinct real requests and clears on a new scope', () => {
  const {host,frame,view,sample,tick}=series();
  const result={selectorHash:'same',revision:'stable',knownIdle:true,newInformation:false};
  const call=i=>host.observe(frame,'mc_queue',{}, {}, {...result,requestId:'q'+i});
  for(let i=0;i<4;i++){call(i);call(i);assert.equal(sample().changeNeeded,undefined)}
  call(4);assert.equal(sample().changeNeeded,'replan');
  assert.equal(host.capabilities().inspections,5);
  view.stageId='job/second';assert.equal(tick(1002).changeNeeded,undefined);
  frame.goal.activation='disarmed';assert.equal(sample(),undefined);
});
actual('the original unknown body ID wins over advice, including through a goal change', () => {
  const {host,frame,sample}=series();
  host.observe(frame,'mc_body',{op:'act'}, {data:{status:'unknown',retryAllowed:false,requestId:'x'}});
  frame.goal.id='g2';
  const n=sample();
  assert.equal(n.activity.stage,'reconcile');assert.equal(n.originalRequestId,'x');
  assert.equal(host.idleBlocked(frame),true);assert.equal(host.takeIdleCue(frame),undefined);
});
const refusalTest = sdk?.IdleReadinessWakePolicy?.prototype.noteRefusal ? test : test.skip;
refusalTest('only distinct undelivered public drafts earn one fresh SDK decision, never a resend', () => {
  for (const mode of ['verified','duplicate','reply','unknown','new-conversation','busy','held']) {
    const {host,frame,tick}=series();
    tick(91000);assert.equal(host.takeIdleCue(frame),'initial');
    tick(271000);assert.equal(host.takeIdleCue(frame),'retry');
    const reject=id=>host.observe(frame,'mymc_chat',{}, {control:{requestId:id},
      data:{unsolicitedDraft:mode!=='reply'},meta:{chatDelivery:{protocol:'agent-mc/chat-delivery/v1',
        status:mode==='unknown'?'unknown':'rejected',dispatchStarted:false}}});
    tick(450998);reject('one');tick(450999);reject(mode==='duplicate'?'one':'two');
    if(mode==='new-conversation')host.clearRefusals();
    if(mode==='busy')frame.execution.pendingCalls=1;
    if(mode==='held')frame.goal.activation='disarmed';
    tick(451001);assert.equal(host.takeIdleCue(frame),mode==='verified'?'recheck':undefined,mode);
    tick(700000);assert.equal(host.takeIdleCue(frame),undefined);
  }
});

function travelling(identity) {
  const f=series(), {frame,host}=f, now=frame.nowMs, facts=frame.facts;
  if(identity)facts.decisionStability.identity=identity;
  const owner=host.capture(frame,'mymc_do',move);
  const id='native:11', execution={id,kind:'task',terminal:false,phase:'accepted',evidence:{localId:11}};
  frame.execution.activeCount=1;frame.execution.active=[execution];
  Object.assign(facts.liveQueue,{running:{id:11,stepCount:1,stepIndex:0,skill:'goto',pos:{x:0,y:64,z:0},
    travel:{dimension:world,destination:[80,64,0]}}});
  Object.assign(facts.decisionStability,{health:20,food:18,route:{generation:1,positionEpoch:2,task:{id:11},
    risks:[],fighting:false,windowOpen:false,cursorOccupied:false,environment:null}});
  facts.decision={sampledAtMs:now,state:{connection:{ready:true},danger:{hostileCount:0,water:false},constraints:{body:null}}};
  facts.performanceActivity.mode='travel';
  host.observe(frame,'mymc_do',move,{execution},null,owner);
  let steps=0;
  const run=async update=>{
    const before=steps;
    await host.waitForTravel({read:()=>frame,now:()=>frame.nowMs,delay:async ms=>{
      steps++;frame.nowMs+=ms;
      facts.liveQueue.observedAt=facts.performanceActivity.observedAt=
       facts.decision.sampledAtMs=facts.decisionStability.sampledAtMs=frame.nowMs;
      update(facts,steps,frame);
    }});
    return steps-before;
  };
  return {...f,run};
}
actual('one bounded pre-step yield uses two matching SDK samples and no task progress credit',async()=>{
  const {host,run,frame}=travelling();
  frame.facts.liveQueue.running.travel.destination=[100,64,0];
  const advance=f=>f.liveQueue.running.pos.x+=2;
  assert.equal(await run(advance),40);
  assert.equal(host.capabilities().travelYields,1);
  assert.equal(host.capabilities().travelMs,12000);
  assert.equal(host.stats().advanced,0);
  assert.equal(await run(advance),0);
  const stalled=travelling();
  assert.ok(await stalled.run(()=>{})<=6);
  assert.equal(stalled.host.capabilities().travelYields,0);
});
actual('do not defer a message, stalled body, unknown ID, danger, controller change or cross-world sample',async()=>{
  for(const mutate of [
    (f,s)=>s.ready=false, (f,s)=>s.goal.revision++, (f,s)=>s.barrier=true, (f,s)=>s.execution.pendingTactics=1,
    (f,s)=>s.execution.active[0].phase='unknown', f=>f.liveQueue.running.id=9, f=>f.performanceActivity.mode='busy',
    f=>f.decisionStability.health=7, f=>f.decisionStability.food=5, f=>f.decision.state.danger.hostileCount=1,
    f=>f.decisionStability.route.risks.push('danger'), f=>f.partyOpportunity={phase:'status'}, f=>f.socialRequest={},
    f=>f.liveQueue.hold='safety', f=>f.liveQueue.waiting.push({id:12}), f=>f.world.key='another',
    f=>f.liveQueue.running.travel.destination=[90,64,0], f=>f.liveQueue.running.pos.x=-10,
  ]){
    const x=travelling();
    assert.equal(await x.run((facts,step,s)=>mutate(facts,s)),1,String(mutate));
    assert.equal(x.host.capabilities().travelYields,0);
  }
  const x=travelling(); x.frame.execution.active[0].id='foreign';
  assert.equal(await x.run(()=>{}),0);
  const y=travelling(); y.frame.injected=true;
  assert.equal(await y.run(()=>{}),0);
});

import { ModelEventWindow } from '../src/harness-context.mjs';
test('implicit live waits use the committed model cursor, not the concurrently advancing host poll', () => {
  const c=new ModelEventWindow(), args=Object.freeze({waitMs:12000}), run='world:run';
  const snapshot=(cursor=246,r=run)=>({type:'user/message',data:{message:{source:{kind:'runtime-context',form:'snapshot',
    sections:[{name:'minecraft:events',text:JSON.stringify({run:r,nextCursor:cursor,events:[]})}]}}}});
  const wait=(a=args, name='mymc_events')=>c.resolve(name,a,run);
  assert.equal(wait(),args);
  c.observe(snapshot(),run,252);
  for(const n of [12000,15000,20000,25000,30000])assert.deepEqual(wait({waitMs:n}),{run,after:246,waitMs:n});
  c.observe(snapshot(252),run,280);
  assert.deepEqual(wait({limit:4,waitMs:30},'mc_events'),{limit:4,waitMs:30,after:252,run});
  for(const q of [{after:0,waitMs:1},{run:'old',waitMs:1},{waitMs:1,includeArchived:true},{waitMs:0},{limit:25},
    {waitMs:35000},{waitMs:1,unknown:true}])assert.equal(wait(q),q);
  assert.equal(wait(args,'mc_do'),args);
  assert.equal(c.resolve('mc_events',args,'newrun'),args);
  c.observe({type:'compaction/end',data:{}},run,300);
  assert.equal(wait(),args);
  for(const bad of [snapshot(99,'other'),snapshot(301),snapshot(-1),snapshot(2.5)]) {
    c.observe(bad,run,300);assert.equal(wait(),args);
  }
  const spoof=snapshot(1);spoof.data.message.source.kind='operator';
  c.observe(spoof,run,300);assert.equal(wait(),args);
  assert.equal(c.applied,6);
});

import { MinecraftEventInbox } from '../src/harness-bridge.mjs';
test('only an admitted model response can settle an exact run, event cursor and type',()=>{
  const inbox=new MinecraftEventInbox(), c=new ModelEventWindow(), run='live';
  const event=cursor=>({run,cursor,type:'mymc.task',text:'private source'});
  inbox.add([event(3),event(4),event(5)]);
  const admitted=(events,scope=run)=>{
    const e={type:'user/message',data:{source:{kind:'runtime-context',form:'snapshot',
      sections:[{name:'minecraft:events',text:JSON.stringify({run:scope,nextCursor:8,events})}]}}};
    inbox.observe(e,run,c.observe(e,run,10));
  };
  const reply=()=>inbox.observe({type:'assistant/message',data:{message:{source:{kind:'model'},content:[{type:'text',text:'done'}]}}},run);
  for (const type of ['request/error','step/start','turn/end','compaction/end']){
    admitted([event(3)]);
    inbox.observe({type},run);
    reply();
    assert.equal(inbox.pending.length,3);
  }
  admitted([event(3)],'old');reply();
  admitted([{...event(4),type:'mymc.chat'}]);reply();
  assert.equal(inbox.pending.length,3);
  admitted([event(3),event(5)]);
  inbox.add([event(7)]);
  reply();reply();
  assert.deepEqual(inbox.pending.map(x=>x.cursor),[4,7]);
  assert.equal(inbox.stats.delivered,2);
});
test('lost wake notices are presented only through the core condensed view, never raw or cross-run',()=>{
  const inbox=new MinecraftEventInbox();
  const item=(cursor,run='live')=>({run,cursor,type:'mc.task',text:'condensed'});
  inbox.add([{...item(1),text:'private source'},item(2),item(3,'retired')]);
  const newest=[item(9),item(10)];
  const list=inbox.present(newest,[item(1),item(3),...newest],'live',2);
  assert.deepEqual(list,[item(1),item(10)]);
  assert.equal(inbox.pending.length,3);
  assert.deepEqual(inbox.present(newest,newest,'live',2),newest);
  assert.deepEqual(inbox.present(newest,[item(1),...newest],'other',2),newest);
});

actual('a busy walk can avoid a no-op rest only while owned and explicitly in flight',()=>{
  for(const mode of ['travel','busy']){
    const f=travelling();f.frame.facts.performanceActivity.mode=mode;
    assert.equal(f.host.ownedWalk(f.frame),'native:11');
    assert(f.host.idleBlocked(f.frame));
  }
  for(const mutate of [
    f=>f.goal.activation='disarmed', f=>f.ready=false, f=>f.injected=true, f=>f.barrier=true,
    f=>f.execution.generation++, f=>f.execution.active[0].id='different',
    f=>f.execution.pendingCalls++, f=>f.execution.active[0].phase='unknown',
    f=>f.facts.decisionStability.health=10, f=>f.facts.decisionStability.route.fighting=true,
    f=>f.facts.world.key='another', f=>f.facts.liveQueue.running.id=5,
    f=>f.facts.liveQueue.observedAt-=10000, f=>f.facts.partyOpportunity={phase:'plan'},
    f=>f.facts.socialRequest={id:1}, f=>f.facts.liveQueue.waiting.push({id:2}),
  ]){
    const f=travelling(); mutate(f.frame);assert.equal(f.host.ownedWalk(f.frame),undefined);
  }
});


actual('low-health travel counts real SDK movement during a turn without sleeping through a risk',async()=>{
  function start() {
    const f=travelling(), d=f.frame.facts.decisionStability;
    d.health=13.35;
    d.route.risks=['visible-hostile-species-not-attack-intent'];
    f.frame.facts.decision.state.danger.hostileCount=1;
    const first=f.host.travelReading(f.frame,true);
    assert.ok(first);
    assert.equal(f.host.ownedWalk(f.frame),undefined);
    assert.equal(f.host.travelReading(f.frame),undefined);
    const facts=f.frame.facts;
    facts.liveQueue.observedAt=facts.performanceActivity.observedAt=
      facts.decision.sampledAtMs=d.sampledAtMs=f.frame.nowMs+=1500;
    facts.liveQueue.running.pos.x=12;
    return {...f,first};
  }
  const {host,frame,first}=start();
  assert.equal(host.movingRound(first,frame),true);
  assert.equal(host.capabilities().movingRounds,1);
  assert.equal(host.stats().advanced,0);
  assert.equal(host.idleBlocked(frame),true);
  await host.waitForTravel({read:()=>frame,delay:()=>assert.fail('no wait on risk')});
  for(const change of [
    f=>f.facts.liveQueue.running.pos.x=0,
    f=>f.facts.liveQueue.running.pos.x=-4,
    f=>f.facts.liveQueue.running.id++,
    f=>f.facts.liveQueue.observedAt-=1500,
    f=>f.facts.liveQueue.running.travel.destination[0]=81,
    f=>f.facts.world.key='other',
    f=>f.goal.revision++, f=>f.execution.generation++,
    f=>f.goal.activation='disarmed',f=>f.ready=false,
    f=>f.facts.decisionStability.health=12,
    f=>f.facts.decisionStability.route.fighting=true,
    f=>f.facts.decisionStability.route.risks=['imminent'],
    f=>f.facts.decision.state.danger.water=true,
    f=>f.execution.pendingCalls++, f=>f.facts.partyOpportunity={phase:'trial'},
    f=>f.facts.socialRequest={id:1},f=>f.barrier=true,
  ]){
    const f=start();change(f.frame);
    assert.equal(f.host.movingRound(f.first,f.frame),false);
  }
});


actual('the first stationary frame waits only for its own safe transition, without credit for busy motion',async()=>{
 const f=travelling()
 f.frame.facts.liveQueue.running.travel.destination=[100,64,0]
 f.frame.facts.performanceActivity.mode='busy'
 assert.equal(f.host.travelReading(f.frame),undefined)
 const polls=await f.run((facts,n)=>{
   if(n>=3)facts.performanceActivity.mode='travel'
   facts.liveQueue.running.pos.x+=2
 })
 assert.equal(polls,40)
 assert.equal(f.host.capabilities().travelStarts,1)
 assert.equal(f.host.capabilities().travelTransitions,1)
 assert.equal(f.host.capabilities().travelYields,1)
 assert.equal(f.host.stats().advanced,0)
 assert.equal(await f.run(()=>{}),0)
 const stuck=travelling()
 stuck.frame.facts.performanceActivity.mode='busy'
 assert.equal(await stuck.run(facts=>facts.liveQueue.running.pos.x++),4)
 assert.equal(stuck.host.capabilities().matchedTrips,0)
 assert.equal(stuck.host.capabilities().travelYields,0)
 assert.equal(await stuck.run(()=>{}),0)
 for(const change of [
    f=>f.partyOpportunity={phase:'status'},f=>f.socialRequest={id:1},f=>f.decisionStability.health=10,
    f=>f.decisionStability.food=8,f=>f.decisionStability.route.fighting=true,f=>f.decision.state.danger.water=true,
    f=>f.decision.state.danger.hostileCount=1,f=>f.decisionStability.route.risks.push('danger'),
    f=>f.liveQueue.running.id++,(f,s)=>s.execution.active[0].id='not-mine',(f,s)=>s.goal.revision++,
    (f,s)=>s.ready=false,(f,s)=>s.barrier=true,(f,s)=>s.execution.active[0].phase='unknown',
 ]){
   const x=travelling()
   x.frame.facts.performanceActivity.mode='busy'
   assert.equal(await x.run((facts,n,s)=>change(facts,s)),1,String(change))
   assert.equal(x.host.capabilities().travelTransitions,0)
 }
 const late=travelling()
 late.frame.facts.performanceActivity.mode='busy'
 late.frame.nowMs+=1600
 assert.equal(await late.run(()=>{}),0)
})

test('a successful same-step read replaces an obsolete occupied advice before context, without idle ticks or credit',()=>{
  const {frame,view} = series();
  const calls = [];
  class FakePlanner {
    plan({busy,options}) {
      calls.push(options);
      return busy ? {stage:'wait',reason:'occupied'} : {stage:'prepare',optionId:options.at(-1).id};
    }
  }
  const host = new CoreGoalAdvice({ActivityPlanner:FakePlanner},()=>view);
  frame.execution.pendingCalls=1;
  host.sample(frame);
  assert.equal(host.snapshot(frame).activity.reason,'occupied');
  const before=host.stats();
  host.state.idle={sample(){assert.fail('No idle sampling at model admission');}};
  frame.execution.pendingCalls=0;
  view.options.push({id:'meeting',kind:'cooperate',available:true,value:10});
  host.refreshActivity(frame);
  assert.equal(host.snapshot(frame).activity.optionId,'meeting');
  assert.deepEqual(host.stats(),before);
  assert.equal(host.state.turn,0);
  assert.equal(host.capabilities().admittedAdvice,1);
  frame.facts.liveQueue.waiting=[{id:1}];
  host.refreshActivity(frame);
  assert.equal(host.snapshot(frame).activity.reason,'occupied');
  for (const edit of [f=>f.ready=false, f=>f.goal.activation='disarmed', f=>f.goal.phase='paused',
        f=>delete f.facts.world.key, f=>f.execution.phase='closed']) {
    const next=structuredClone(frame);edit(next);host.refreshActivity(next);
  }
  assert.equal(calls.length,3);
});

actual('the packed SDK sees a newly offered option before the next poll and retires it on busy',()=>{
  const {frame,host,view,sample}=series();
  frame.execution.pendingCalls=1;
  assert.equal(sample().activity.reason,'occupied');
  frame.execution.pendingCalls=0;
  view.options=[{id:'follow-up',kind:'prepare',available:true,value:10}];
  const before=host.stats();
  host.refreshActivity(frame);
  assert.equal(host.snapshot(frame).activity.optionId,'follow-up');
  frame.facts.performanceActivity.mode='busy';
  host.refreshActivity(frame);
  assert.equal(host.snapshot(frame).activity.reason,'occupied');
  assert.deepEqual(host.stats(),before);
});

async function guardedPacing({initial,after,interrupt,sources,step=1,abort=false}={}){
  const {host,frame}=series();
  const source={kind:'goal',goalId:frame.goal.id,revision:frame.goal.revision,round:22};
  frame.goal.roundsStarted=source.round;
  const f=frame.facts,d=f.decisionStability;
  f.performanceActivity.mode='busy';
  Object.assign(d,{identity:['realm','self'],health:18,food:16});
  Object.assign(d.route,{fighting:true,waiting:[],task:null,windowOpen:false,cursorOccupied:false});
  f.decision={sampledAtMs:frame.nowMs,state:{health:18,food:16,connection:{ready:true},
    action:{task:null,queued:0,fighting:true}}};
  const clock=new AbortController();
  const payload={step,messages:(sources??[source]).map(source=>({role:'user',source}))};
  initial?.(frame);
  let ticks=0;
  await host.waitForNativeControl({payload,signal:clock.signal,now:()=>frame.nowMs,
    read:()=>ticks&&interrupt?undefined:frame,delay:async ms=>{
      ticks++;
      assert.equal(ms,250);
      frame.nowMs+=ms;
      f.performanceActivity.observedAt=f.liveQueue.observedAt=d.sampledAtMs=f.decision.sampledAtMs=frame.nowMs;
      if(abort)clock.abort();
      after?.(frame,ticks);
    }});
  return {stats:host.sessionStats,ticks,frame};
}

test('only the fresh goal-only first step can briefly yield to confirmed native control',async()=>{
  const full=await guardedPacing();
  assert.equal(full.ticks,24);
  assert.equal(full.stats.nativeControlMs,6000);
  assert.equal(full.stats.nativeControlWaits,1);
  assert.equal(full.frame.goal.roundsStarted,22);
  assert.equal(full.frame.goal.activation,'armed');
  for(const opt of [{abort:true},{interrupt:true},{after:f=>f.facts.decisionStability.route.fighting=false},
    {after:f=>f.facts.socialRequest={}},{after:f=>f.facts.partyOpportunity={}},
    {after:f=>f.facts.decision.state.health=f.facts.decisionStability.health=14},
    {after:f=>f.facts.world.key='server:other'},{after:f=>f.goal.revision++},
    {after:f=>f.execution.run='other'},{after:f=>f.ready=false},{after:f=>f.barrier=true},
    {after:f=>f.goal.activation='disarmed'},{after:f=>f.facts.liveQueue.waiting.push({})}]){
    const r=await guardedPacing(opt);
    assert.equal(r.ticks,1);assert.equal(r.stats.nativeControlMs,250);
  }
});
test('operator messages, stale views, pending results and ordinary busy flags never wait for native control',async()=>{
  const src={kind:'goal',goalId:'g',revision:1,round:22};
  for(const opt of [{sources:[src,{kind:'mc-harness'}]},{sources:[{kind:'mc-autonomy'}]},
    {sources:[{...src,round:21}]},{sources:[{...src,goalId:'another'}]},{step:2},
    {initial:f=>f.execution.activeCount++},{initial:f=>f.execution.pendingCalls++},
    {initial:f=>f.facts.decisionStability.guards={nativePending:true}},
    {initial:f=>f.facts.decision.state.action.fighting=false},{initial:f=>f.injected=true},
    {initial:f=>f.facts.liveQueue.observedAt-=4500},{initial:f=>f.facts.decisionStability.route.fighting=false},
    {initial:f=>f.facts.world.key='*'},{initial:f=>f.facts.performanceActivity.inventoryRecovery={}},
    {initial:f=>f.facts.decisionStability.identity=['realm']},{initial:f=>delete f.execution.generation},
    {sources:[{...src,round:22.5}],initial:f=>f.goal.roundsStarted=22.5},
    {initial:f=>delete f.facts.decisionStability.food},{initial:f=>f.facts.decisionStability.route.windowOpen=true}]){
    const r=await guardedPacing(opt);
    assert.equal(r.ticks,0);assert.equal(r.stats.nativeControlWaits,0);
  }
});

import {partyNoticeAt} from '../src/qiandengji/party-context.mjs';
function arrivingForParty() {
  const f=travelling(['profile','self']), {host,frame}=f;
  const v=frame.facts.partyOpportunity={phase:'status',verifyNotice:'gather',at:1000,noticeAt:900,
    gather:{goal:'arena',leaderName:'GuideOne',at:900,confirmed:false}};
  const ctrl=new AbortController();
  let polls=0;
  const run=async(update=()=>{})=>{
    const before=polls;
    await host.waitForPartyWalk({read:()=>frame,signal:ctrl.signal,noticeAt:partyNoticeAt,now:()=>frame.nowMs,
      delay:async ms=>{
        frame.nowMs+=ms; polls++;
        const s=frame.facts;
        s.liveQueue.observedAt=s.decision.sampledAtMs=s.performanceActivity.observedAt=
          s.decisionStability.sampledAtMs=v.at=frame.nowMs;
        update(frame,polls);
      }});
    return polls-before;
  };
  return {...f,gather:v,ctrl,run};
}
actual('a live gather at the end of our own walk may wait for its real terminal before checking the roster',async()=>{
  const f=arrivingForParty(),e=f.frame.execution;
  assert.equal(f.host.ownedWalk(f.frame),undefined);
  assert.equal(f.host.travelReading(f.frame),undefined);
  assert.equal(await f.run((frame,n)=>{
    if(n===4){e.active=[];e.activeCount=0;frame.facts.liveQueue.running=null;}
  }),4);
  assert.equal(f.host.stats().advanced,0);
  assert.equal(f.host.capabilities().partyWalkWaits,1);
  assert.equal(f.host.capabilities().partyWalkMs,400);
  assert.equal(f.host.capabilities().travelYields,0);
  assert.equal(f.gather.gather.confirmed,false);
  const g=arrivingForParty();
  assert.equal(await g.run(),15);
  assert.equal(await g.run(),0);
  assert.equal(g.frame.execution.activeCount,1);
});
actual('a pending gather cannot extend a permit, overlap an operator request or hide a safety change',async()=>{
  for(const mutate of [
    f=>f.execution.active[0].id='another',f=>f.facts.liveQueue.running.id=17,f=>f.barrier=true,f=>f.blocked=true,
    f=>f.execution.pendingCalls++,f=>f.goal.activation='paused',f=>f.facts.socialRequest={},
    f=>f.facts.decisionStability.route.risks.push('danger'),f=>f.facts.decisionStability.guards={nativePending:true},
    f=>f.facts.decision.state.danger.water=true,f=>f.facts.decision.state.danger.hostileCount=1,
    f=>f.facts.partyOpportunity.gather.confirmed=true,f=>f.facts.partyOpportunity.gather.at=1,
    f=>f.facts.partyOpportunity.verifyNotice='invite',f=>f.facts.partyOpportunity.gather.goal='here',
    f=>f.facts.partyOpportunity.phase='roster',f=>f.facts.partyOpportunity.gather.leaderName='',
    f=>f.facts.partyOpportunity.noticeAt=1100,f=>f.facts.decisionStability.health=12]){
      const x=arrivingForParty();mutate(x.frame);
      assert.equal(await x.run(),0,mutate.toString());
  }
  for(const mutate of [f=>f.goal.revision++,f=>f.facts.world.key='test:changed',
    f=>f.facts.decisionStability.health--,f=>f.facts.partyOpportunity.gather.leaderName='SomeoneElse',
    f=>f.facts.decisionStability.route.fighting=true,f=>f.facts.decisionStability.route.generation++,
    f=>f.facts.decisionStability.identity[0]='other',f=>f.facts.socialRequest={id:1},f=>f.ready=false]){
      const x=arrivingForParty();
      assert.equal(await x.run(mutate),1,mutate.toString());
  }
  const stop=arrivingForParty();
  assert.equal(await stop.run(()=>stop.ctrl.abort()),1);
});

actual('a fresh receipt may precede the first queue frame without spending a model step',async()=>{
  const f=travelling(), {frame,host}=f, q=frame.facts.liveQueue, d=frame.facts.decisionStability;
  const run=q.running;
  q.running=null; d.route.task=null; frame.facts.performanceActivity.mode='idle';
  const steps=await f.run((facts,n)=>{
    if (n===4) {
      q.running=run; d.route.task={id:run.id}; facts.performanceActivity.mode='travel';
    }
    if(n>=4)run.pos.x+=2;
    if(n===12){frame.execution.active=[];frame.execution.activeCount=0;q.running=null;d.route.task=null;}
  });
  assert.equal(steps,12);
  assert.equal(host.capabilities().travelFrameWaits,1);
  assert.equal(host.capabilities().travelYields,1);
  assert.equal(host.stats().advanced,0);
});
actual('a late frame must not wait through interrupted ownership, missing proof or a safety change',async()=>{
  for(const change of [
    (f,s)=>s.ready=false,(f,s)=>s.injected=true,(f,s)=>s.barrier=true,(f,s)=>s.goal.revision++,
    (f,s)=>s.execution.active[0].phase='unknown',(f,s)=>s.execution.pendingCalls++,
    (f,s)=>s.execution.detachedCount++,(f,s)=>s.execution.active[0].id='foreign',
    f=>f.world.key='elsewhere',f=>f.decisionStability.route.generation++,f=>f.decisionStability.health--,
    f=>f.socialRequest={},f=>f.partyOpportunity={phase:'status'},f=>f.liveQueue.hold='hold',
    f=>f.decisionStability.guards={nativePending:true},f=>f.decisionStability.route.risks.push('hazard'),
    f=>f.decision.state.danger.water=true,f=>f.decision.state.danger.hostileCount++,
    f=>f.decisionStability.route.windowOpen=true,f=>f.performanceActivity.mode='travel',
  ]){
    const x=travelling(), f=x.frame.facts;
    f.liveQueue.running=null; f.decisionStability.route.task=null; f.performanceActivity.mode='idle';
    assert.equal(await x.run((facts,n,s)=>change(facts,s)),1,String(change));
    assert.equal(x.host.capabilities().matchedTrips,0);
  }
  const x=travelling(), f=x.frame.facts;
  f.liveQueue.running=null; f.decisionStability.route.task=null; f.performanceActivity.mode='idle';
  const count=await x.run(()=>{});
  assert.ok(count>=1&&count<=12);
  assert.ok(x.frame.nowMs<=2200);
  assert.equal(await x.run(()=>{}),0);
});
actual('one flat two-block distance bucket on a 1 Hz SDK stream does not end a progressing trip',async()=>{
  const x=travelling(), f=x.frame.facts;
  let polls=0;
  await x.host.waitForTravel({read:()=>x.frame,now:()=>x.frame.nowMs,delay:async ms=>{
    polls++;
    x.frame.nowMs+=ms;
    const n=Math.floor((x.frame.nowMs-1000)/1000);
    const at=1000+n*1000;
    f.liveQueue.observedAt=f.performanceActivity.observedAt=f.decisionStability.sampledAtMs=f.decision.sampledAtMs=at;
    f.liveQueue.running.pos.x=n<3?n*4:n===3?9:n*4-4;
    if(n===10){f.liveQueue.running=null;x.frame.execution.active=[];x.frame.execution.activeCount=0;}
  }});
  assert.ok(polls>30&&polls<=35);
  assert.equal(x.host.capabilities().travelYields,1);
  assert.equal(x.host.stats().advanced,0);
});

actual('an SDK terminal subscription releases on completion and grants no progress on its own',async()=>{
  const x=travelling(), f=x.frame.facts;
  f.liveQueue.running.travel.destination=[6,64,0];
  assert.equal(x.host.travelReading(x.frame,true),undefined);
  const count=await x.run((facts,n,s)=>{
    if(n===4){s.execution.activeCount=0;s.execution.active=[];facts.liveQueue.running=null;}
  });
  assert.equal(count,4);
  assert.equal(x.host.capabilities().travelTerminalWaits,1);
  assert.equal(x.host.capabilities().travelYields,0);
  assert.equal(x.host.stats().advanced,0);
  const expired=travelling();
  expired.frame.facts.liveQueue.running.travel.destination=[6,64,0];
  await expired.run(()=>{});
  assert.equal(expired.frame.nowMs,3100);
  assert.equal(await expired.run(()=>{}),0);
});
actual('a matching route can switch to the SDK terminal key and still stop on any interruption',async()=>{
  for(const mutate of [
    (f,s)=>s.ready=false,(f,s)=>s.execution.active[0].id='other',(f,s)=>s.goal.revision++,
    f=>f.liveQueue.running.travel.destination=[83,64,0],f=>f.liveQueue.running.pos.x=1,
    f=>f.decisionStability.route.positionEpoch++,f=>f.decisionStability.food--,
    f=>f.socialRequest={},f=>f.partyOpportunity={phase:'status'},f=>f.decision.state.danger.hostileCount++,
    f=>f.decisionStability.guards={pending:true},f=>f.liveQueue.hold='stop',f=>f.decision.state.danger.water=true,
  ]){
    const x=travelling();
    const count=await x.run((facts,n,frame)=>{
      if(n===1)facts.liveQueue.running.pos.x=5;
      if(n===2)facts.liveQueue.running.pos.x=75;
      if(n===3)mutate(facts,frame);
    });
    assert.equal(count,3,String(mutate));
    assert.equal(x.host.capabilities().travelTerminalWaits,1);
  }
});

function finishWalk(facts,frame){
 const e=frame.execution,r=e.active[0];
 e.active=[];e.activeCount=0;e.latestTerminal={kind:'task',id:r.id,terminal:true,phase:'completed'};
 facts.liveQueue.running=null;
 const route=facts.decisionStability.route;
 route.task=null;route.waiting=[];
 facts.performanceActivity.mode='busy';
 facts.decision.state.constraints.grounded=true;
}
actual('a completed receipt can precede the next safe native frame, without creating activity',async()=>{
 for(const prior of [false,true]){
   const f=travelling(), {frame,host}=f, facts=frame.facts;
   if(prior){
     facts.liveQueue.running=null;facts.decisionStability.route.task=null;facts.performanceActivity.mode='idle';
   }else facts.liveQueue.running.travel.destination=[5,64,0];
   const count=await f.run((facts,n,s)=>{
     if(n===1)finishWalk(facts,s);
     if(n===5)facts.performanceActivity.mode='idle';
   });
   assert.equal(count,5);
   assert.equal(host.capabilities().travelSettleWaits,1);
   assert.equal(host.capabilities().travelSettleMs,400);
   assert.equal(host.stats().advanced,0);
   assert.equal(host.capabilities().travelYields,0);
 }
});
actual('post-terminal coalescing is bounded and stops on risk, overlap, changed scope or missing proof',async()=>{
 const mutators=[
   (f,s)=>s.execution.latestTerminal.phase='blocked',(f,s)=>s.execution.latestTerminal.id='foreign',
   (f,s)=>s.execution.latestTerminal.terminal=false,(f,s)=>s.execution.generation++,
   (f,s)=>s.execution.run='next',(f,s)=>s.goal.revision++,(f,s)=>s.execution.activeCount++,
   (f,s)=>s.execution.pendingTactics++,(f,s)=>s.execution.detachedCount++,(f,s)=>s.barrier=true,(f,s)=>s.ready=false,
   f=>f.socialRequest={},f=>f.partyOpportunity={phase:'status'},f=>f.decisionStability.route.hold='stop',
   f=>f.decisionStability.route.risks=['fire'],f=>f.decisionStability.route.environment='danger',
   f=>f.decision.state.constraints.grounded=false,f=>f.decision.state.danger.hostileCount++,
   f=>f.decisionStability.route.generation++,f=>f.decisionStability.route.positionEpoch++,
   f=>f.decisionStability.guards={nativePending:true},f=>f.world.key='other',f=>f.decisionStability.health--,
   f=>f.performanceActivity.inventoryRecovery=true,f=>f.liveQueue.running={id:21},
 ];
 for(const change of mutators){
   const x=travelling();
   const n=await x.run((facts,i,frame)=>{
     if(i===1)finishWalk(facts,frame);
     if(i===2)change(facts,frame);
   });
   assert.equal(n,2,String(change));
   assert.equal(x.host.capabilities().travelSettleMs,100);
 }
 const stale=travelling();
 assert.equal(await stale.run((facts,n,frame)=>{if(n===1)finishWalk(facts,frame)}),13);
 assert.equal(stale.host.capabilities().travelSettleMs,1200);
});

actual('a newly arrived gather can share one progressing walk until its own terminal and idle frames',async()=>{
  const x=arrivingForParty();
  const count=await x.run((s,n)=>{
    if(n<53&&n%10===0)s.facts.liveQueue.running.pos.x+=4;
    if(n===53)finishWalk(s.facts,s);
    if(n===59)s.facts.performanceActivity.mode='idle';
  });
  assert.equal(count,59);
  assert.equal(x.host.capabilities().partyWalkMs,5900);
  assert.equal(x.host.capabilities().travelSettleMs,600);
  assert.equal(x.host.stats().advanced,0);
  assert.equal(x.gather.gather.confirmed,false);
});
actual('a moving gather never extends the notice and releases on a new party, damage or stopped progress',async()=>{
  for(const change of [
    s=>s.facts.partyOpportunity.verifyNotice='invite',s=>s.facts.partyOpportunity.gather.leaderName='Other',
    s=>s.facts.decisionStability.health--,s=>s.facts.decisionStability.route.risks.push('danger'),
    s=>s.facts.liveQueue.running.travel.destination=[101,64,0],s=>s.execution.active[0].phase='unknown'
  ]){
    const x=arrivingForParty();
    assert.equal(await x.run((s,n)=>{
      if(n===8)s.facts.liveQueue.running.pos.x+=4;
      if(n===18)change(s);
    }),18,String(change));
  }
  const stalled=arrivingForParty();
  assert.ok(await stalled.run((s,n)=>{if(n===7)s.facts.liveQueue.running.pos.x+=4})<=31);
  const end=arrivingForParty(), f=end.frame.facts;
  f.liveQueue.observedAt=f.decision.sampledAtMs=f.performanceActivity.observedAt=
    f.decisionStability.sampledAtMs=end.gather.at=end.frame.nowMs=end.gather.noticeAt+59650;
  assert.ok(await end.run((s)=>{s.facts.liveQueue.running.pos.x+=4})<=3);
});
