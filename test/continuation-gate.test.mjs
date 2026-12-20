import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AutonomousContinuation, CoreGoalAdvice, continuationGate } from '../src/harness-autonomy.mjs';

function fixture() {
  const sessionId = 'owner', agent = { id: sessionId, status: 'idle', session: { id: sessionId },
    inbox: { nextStep: [], nextTurn: [] } };
  const agents = { get: () => agent, roots: () => [agent], isOwnedBy: () => false, list: () => [agent] };
  const goal = { id: 'follow', revision: 1, roundsStarted: 39, maxGoalRounds: 40, phase: 'active', activation: 'armed' };
  const execution = { run: 'A', generation: 1, revision: '1', phase: 'started',
    activeCount: 0, detachedCount: 0, pendingCalls: 0, pendingTactics: 0 };
  const frame = { agents, agent, goal, ready: true, blocked: false, execution };
  const calls = [];
  const goals = {
    get: () => ({ ...goal }), disarm: () => { goal.activation = 'disarmed'; },
    edit(_, ref, change) { assert.equal(ref.revision, goal.revision); calls.push('edit');
      Object.assign(goal, change); goal.revision++; return { ...goal }; },
    resume(_, ref) { assert.equal(ref.revision, goal.revision); calls.push('resume');
      goal.activation = 'armed'; goal.revision++; return { ...goal }; },
  };
  const continuation = new AutonomousContinuation({ config: { autonomy: { mode: 'continuous' }, autonomousWake: false } });
  continuation.bind(goal);
  continuation.rest('step-window', { goals, agent }, 0);
  const advice = new CoreGoalAdvice({});
  const tick = (eventWake = false, flush = async () => {}) => continuation.tick({ agent, goals, flush,
    ready: continuationGate({ sessionId, read: () => frame, advice, eventWake }) });
  return { goal, frame, execution, agent, agents, advice, goals, calls, tick, continuation };
}

test('native continuation cannot race an event or outstanding work even with idle wake off', async () => {
  const f = fixture();
  assert.equal(await f.tick(true), false);
  for (const field of ['activeCount','detachedCount','pendingTactics','pendingCalls']) {
    f.execution[field] = 1; assert.equal(await f.tick(), false, field); f.execution[field] = 0;
  }
  for (const field of ['barrier','managedPending','blocked']) {
    f.frame[field] = true; assert.equal(await f.tick(), false, field); f.frame[field] = false;
  }
  for (const queue of Object.values(f.agent.inbox)) {
    queue.push({}); assert.equal(await f.tick(), false); queue.pop();
  }
  f.agents.list = () => [f.agent, { id: 'child', status: 'running' }];
  f.agents.isOwnedBy = id => id === 'child';
  assert.equal(await f.tick(), false);
  f.agents.list = () => [f.agent];
  f.frame.ready = false; assert.equal(await f.tick(), false); f.frame.ready = true;
  f.advice.pendingBody = { requestId: 'unconfirmed' };
  assert.equal(await f.tick(), false);
  assert.deepEqual(f.calls, []);
  f.advice.pendingBody = undefined;
  assert.equal(await f.tick(), true);
  assert.equal(await f.tick(), false);
  assert.deepEqual(f.calls, ['edit', 'resume']);
});

test('an admission invalidated across flush cannot resume even if the updated window was persisted', async () => {
  for (const mutate of [
    f => { f.execution.generation++; }, f => { f.execution.run = 'B'; }, f => { f.execution.revision = '2'; },
    f => { f.agent.inbox.nextTurn.push({}); }, f => { f.frame.ready = false; },
    f => { f.frame.managedPending = true; }, f => { f.agent.session = { id: 'owner' }; },
    f => { f.goal.phase = 'paused'; }, f => { f.execution.pendingCalls = 1; },
  ]) {
    const f = fixture();
    assert.equal(await f.tick(false, async () => mutate(f)), false);
    assert.deepEqual(f.calls, ['edit']);
  }
});

test('an owned disarmed hold can wake on a buffered event, with no synthetic or duplicate goal', async () => {
  const f = fixture();
  f.continuation.hold.notBefore = Date.now() + 60_000;
  assert.equal(await f.tick(), false);
  f.continuation.wake(['mention']);
  assert.equal(await f.tick(), true);
  assert.equal(await f.tick(), false);
  assert.deepEqual(f.calls, ['edit', 'resume']);
});


// When the DSH round driver races a host disarm it restores the generated
// context (and only that context) to next-step, without entering the round.
const returnedSnapshot = () => ({
  id: 'e2810517-18f6-47e5-a7e1-2c34eefbcdc5', role: 'user',
  source: {kind: 'runtime-context', form: 'snapshot',
    sections: ['minecraft:autonomy','minecraft:fact-updates','minecraft:events','minecraft:retry-evidence',
      'minecraft:method-progress','minecraft:host-policy','minecraft:plan-review'].map(name => ({name}))},
  content: [{ type: 'text', text: 'runtime snapshot' }],
});
function held() {
  const f = fixture();
  f.frame.ownedHold = f.continuation.hold;
  f.frame.ownedHold.reason = 'noop';
  f.agent.inbox.nextStep.push(returnedSnapshot());
  return f;
}
test('a single DSH-restored snapshot cannot deadlock an owned rest, including a durable extension', async () => {
  for (const limited of [false,true]) {
    const f = held();
    if (!limited) f.goal.roundsStarted = 25;
    const prior = structuredClone(f.agent.inbox);
    assert.equal(await f.tick(), true);
    assert.deepEqual(f.calls, limited ? ['edit','resume'] : ['resume']);
    assert.deepEqual(f.agent.inbox, prior, 'only DSH may claim the restored input');
    assert.equal(await f.tick(), false);
  }
});
test('queued human input, wrong owner, pause, work or another restored context cannot authorize a resume', async () => {
  for (const mutate of [
    f => { f.frame.ownedHold = null; }, f => { f.goal.revision++; },
    f => { f.goal.phase = 'paused'; }, f => { f.frame.ready = false; },
    f => { f.agent.inbox.nextStep.push(returnedSnapshot()); },
    f => { f.agent.inbox.nextStep[0].source.kind = 'mc-harness'; },
    f => { f.agent.inbox.nextStep[0].source.sections = []; },
    f => { f.agent.inbox.nextStep[0].source.sections.push({name:'other:context'}); },
    f => { f.agent.inbox.nextStep[0].content.push({type:'image'}); },
    f => { f.agent.inbox.nextTurn.push({role:'user'}); },
    f => { f.execution.activeCount = 1; }, f => { f.advice.pendingBody = {requestId:'unknown'}; },
    f => { f.frame.facts = {decisionStability:{guards:{nativePending:true}}}; },
  ]) {
    const f = held(); mutate(f);
    assert.equal(await f.tick(), false);
    assert.deepEqual(f.calls, []);
  }
  const f = held();
  assert.equal(await f.tick(false, async () => f.agent.inbox.nextStep.push({role:'user'})), false);
  assert.deepEqual(f.calls, ['edit']);
});


function injuryHold(noticeAt){
  const f=fixture(), {goal,frame,advice,continuation,goals,agent}=f
  const nowMs=frame.nowMs=Date.now()
  const facts=frame.facts={
    world:{key:'test:realm'},
    decisionStability:{sampledAtMs:nowMs,health:5,food:10,identity:['me','world'],guards:{},
      route:{generation:1,waiting:[],fighting:false,windowOpen:false,cursorOccupied:false,hold:null,task:null,environment:null,risks:['low-health']}},
    decision:{sampledAtMs:nowMs,state:{health:5,food:10,connection:{ready:true},constraints:{body:null},action:{fighting:false,queued:0,task:null}}},
    liveQueue:{observedAt:nowMs,running:null,hold:null,waiting:[]},
    performanceActivity:{mode:'busy',observedAt:nowMs,scopeId:'scope'}
  }
  const rest=()=>{
    goal.activation='armed'
    frame.ownedHold=null
    advice.sample(frame,{endTurn:true})
    continuation.rest('noop',{goals,agent},60000)
    frame.ownedHold=continuation.hold
  }
  rest()
  const cycle=(flush=async()=>{},eventWake=false)=>continuation.tick({agent,goals,flush,
    ready:continuationGate({sessionId:agent.id,read:()=>frame,advice,eventWake}),
    reviewWindow:()=>advice.reviewWindow(frame,noticeAt)})
  return {...f,cycle,facts,rest}
}

test('fresh low health after the last damage event shortens one owned rest without an idle cue', async()=>{
  const f=injuryHold()
  assert.equal(f.advice.idleBlocked(f.frame),true)
  assert.equal(await f.cycle(undefined,true),false)
  assert.equal(await f.cycle(),true)
  assert.deepEqual(f.calls,['edit','resume'])
  assert.equal(f.advice.capabilities().recoveryResumes,1)
  f.rest()
  assert.equal(await f.cycle(),false)
  f.facts.performanceActivity.mode='idle'
  f.facts.decisionStability.route.risks=[]
  f.facts.decision.state.health=f.facts.decisionStability.health=19
  f.advice.sample(f.frame)
  assert.equal(await f.cycle(),false)
  f.facts.performanceActivity.mode='busy'
  f.facts.decisionStability.route.risks=['low-health']
  f.facts.decision.state.health=f.facts.decisionStability.health=7
  assert.equal(await f.cycle(),true)
  assert.equal(f.advice.capabilities().recoveryResumes,2)
})
test('an unattended recovery review cannot resume stale or manually suspended work', async()=>{
  for(const change of [
    f=>f.frame.blocked=true,f=>f.frame.ready=false,f=>f.agent.status='running',
    f=>f.execution.pendingCalls=1,f=>f.execution.detachedCount=1,f=>f.facts.decisionStability.guards.nativePending=true,
    f=>f.facts.decisionStability.route.fighting=true,f=>f.facts.decisionStability.route.environment='lava',
    f=>f.facts.decisionStability.route.risks=[],f=>f.facts.decisionStability.health=0,
    f=>f.facts.decision.state.health=20,f=>f.facts.decision.sampledAtMs-=3501,
    f=>f.facts.decisionStability.route.windowOpen=true,f=>f.facts.liveQueue.running={id:7},
    f=>f.facts.decision.state.constraints.body='hold', f=>f.facts.world.key='test:other', f=>f.execution.generation++,
    f=>f.execution.latestTerminal={phase:'unknown'}, f=>f.continuation.hold.reason='step-window',
    f=>f.frame.injected=true, f=>f.goal.revision++, f=>f.continuation.suspend(), f=>f.frame.barrier=true
  ]){
    const f=injuryHold()
    change(f)
    assert.equal(await f.cycle(),false,String(change))
    assert.equal(f.advice.capabilities().recoveryResumes,0)
  }
  for (const change of [f=>f.facts.liveQueue.hold={}, f=>f.goal.revision++,f=>f.facts.world.key='test:other',f=>f.continuation.suspend()]){
    const f=injuryHold()
    assert.equal(await f.cycle(async()=>change(f)),false)
    assert.deepEqual(f.calls,['edit'])
    assert.equal(f.advice.capabilities().recoveryResumes,0)
  }
})


test('a time-limited pack notice can shorten an owned rest once, never during an unsafe turn',async()=>{
  const read=(v,now)=>v.at<=now && now-v.at<3500?v.noticeAt:undefined
  const set=(f,at=f.frame.nowMs-20000)=>{
    const {facts}=f
    facts.performanceActivity.mode='idle'
    facts.decisionStability.route.risks=[]
    facts.decision.state.health=facts.decisionStability.health=20
    facts.partyOpportunity={at:f.frame.nowMs,noticeAt:at}
  }
  const f=injuryHold(read)
  set(f)
  assert(await f.cycle())
  assert.equal(f.advice.capabilities().noticeResumes,1)
  f.rest()
  assert(!await f.cycle())
  f.facts.partyOpportunity.noticeAt+=10000
  assert(!await f.cycle())
  for (const change of [
    f=>f.frame.ready=false, f=>f.facts.partyOpportunity.at-=4000,
    f=>f.facts.partyOpportunity.noticeAt=f.frame.nowMs-60000,
    f=>f.facts.performanceActivity.mode='busy', f=>f.facts.decisionStability.route.fighting=true,
    f=>f.facts.decisionStability.route.windowOpen=true, f=>f.facts.liveQueue.running={id:12},
    f=>f.facts.decision.state.food=f.facts.decisionStability.food=6,
    f=>f.execution.pendingCalls=1, f=>f.agent.inbox.nextTurn.push({}), f=>f.continuation.suspend()
  ]){
    const g=injuryHold(read);set(g);change(g)
    assert.equal(await g.cycle(),false,String(change))
  }
  const g=injuryHold(read);set(g)
  assert(!await g.cycle(async()=>g.facts.partyOpportunity.noticeAt++))
  assert.deepEqual(g.calls,['edit'])
  const ordinary=injuryHold();set(ordinary)
  assert(!await ordinary.cycle())
})


import {observedShore} from '../src/harness-autonomy.mjs';
test('a fresh nearby SDK bank is only a current-body reference; projection cannot create a trip',()=>{
 const now=1_800_000_000_000
 const f={ready:true,nowMs:now,execution:{phase:'started',activeCount:0,detachedCount:0,pendingCalls:0,pendingTactics:0},
   facts:{world:{key:'minecraft:overworld'},decisionStability:{identity:['one','self'],guards:{},sampledAtMs:now,route:{
     fighting:false,surfaceWater:true,windowOpen:false,cursorOccupied:false,footing:{kind:'fluid',block:'water',grounded:false},
     risks:['visible-hostile-species-not-attack-intent']}},
     decision:{state:{connection:{ready:true},constraints:{body:null,grounded:false},danger:{water:false}}},
     liveQueue:{observedAt:now,running:null,hold:null,waiting:[]},performanceActivity:{mode:'busy',observedAt:now},
     options:{schema:'minecraft-options/v1',context:{sampledAt:new Date(now-40).toISOString(),backend:'mineflayer',
       inWater:true,headInWater:false,travelling:false,currentVehicle:null,bodyTask:null,bodyRestriction:null,
       confirmedShore:{source:'nearby-observed',at:[3,61,10],distanceBlocks:9}}}}}
 const back=structuredClone(f)
 back.facts.decisionStability.position=[-819.22,61.5,-581.22]
 Object.assign(back.facts.options.context,{waterCrossing:'long_water',oxygen:null,
   confirmedShore:{source:'last-confirmed-shore',at:[-777,64,-568],distanceBlocks:45}})
 assert.deepEqual(observedShore(back),{source:'last-confirmed-shore',worldKey:'minecraft:overworld',
   at:[-777,64,-568],distanceBlocks:45,observedAt:now-40})
 for(const change of [
   (t,d,c)=>c.confirmedShore.source='nearby-observed',(t,d,c)=>c.waterCrossing='ditch',
   (t,d,c)=>c.confirmedShore.distanceBlocks=8,(t,d,c)=>c.confirmedShore.at[1]=75,
   (t,d,c)=>c.oxygen=1,(t,d)=>d.position[0]-=9,(t,d,c)=>c.confirmedShore.at[0]=100,
   (t,d,c)=>c.headInWater=true,(t,d)=>d.route.fighting=true,(t,d)=>d.guards.nativePending=true,
   t=>t.facts.world.key='*',t=>t.nowMs+=5000,t=>t.ready=false
 ]){
   const t=structuredClone(back)
   change(t,t.facts.decisionStability,t.facts.options.context)
   assert.equal(observedShore(t),undefined,String(change))
 }
 const first=observedShore(f)
 assert.deepEqual(first,{worldKey:'minecraft:overworld',at:[3,61,10],distanceBlocks:9,observedAt:now-40})
 first.at[0]=777
 assert.deepEqual(f.facts.options.context.confirmedShore.at,[3,61,10])
 for(const change of [
   t=>t.injected=true,t=>t.ready=false,t=>t.barrier=true,t=>t.execution.activeCount=1,t=>t.nowMs+=4000,
   (t,d)=>d.route.fighting=true,(t,d)=>d.route.hold='pending',(t,d)=>d.route.goalOwner='goal',
   (t,d)=>d.route.windowOpen=true,(t,d)=>d.guards.nativePending=true,t=>t.facts.world.key='*',
   (t,d,c)=>c.sampledAt=new Date(now-700).toISOString(),(t,d,c)=>c.headInWater=true,
   (t,d,c)=>c.confirmedShore.source='chat',(t,d,c)=>c.confirmedShore.at[0]='3',
   (t,d,c)=>c.confirmedShore.distanceBlocks=100,(t,d,c)=>c.bodyTask='active',
   (t,d)=>d.route.footing.block='lava',(t,d)=>d.route.footing.grounded=true,
   (t,d,c)=>c.currentVehicle='boat',(t,d,c)=>c.backend='unrecognized'
 ]){
   const t=structuredClone(f)
   change(t,t.facts.decisionStability,t.facts.options.context)
   assert.equal(observedShore(t),undefined,String(change))
 }
});


function socialHold(core) {
  const f=injuryHold();
  const {facts,advice,frame}=f, now=frame.nowMs;
  advice.core=core;
  advice.companions={allowedPeers:['TestPeer'],range:6,canSpeak:true,canWalk:true};
  facts.performanceActivity.mode='idle';
  facts.decisionStability.route.risks=[];
  facts.decision.state.health=facts.decisionStability.health=20;
  facts.decisionStability.position=[0,64,0];
  facts.decisionStability.route.entities=[
    {name:'TestPeer',id:2,kind:'player',visible:true,playerVerified:true,position:[2,64,0]}];
  const messageId='c68bce19-ffe0-4c0c-b35e-a14e448a095a';
  facts.socialRequest={messageId,channel:'public',speaker:'TestPeer',intent:'invite',text:'一起走吗',
    observedAt:now-1000,expiresAt:now+20000,reply:{replyToMessageId:messageId}};
  return f;
}
test('only a matching SDK reply can shorten an owned rest, with no dispatch or replay',async()=>{
  const core={companionTurn:({facts,now})=>facts.socialRequest?.expiresAt>now?
    {kind:'reply',replyToMessageId:facts.socialRequest.messageId}:null};
  const f=socialHold(core);
  assert.equal(await f.cycle(),true);
  assert.deepEqual(f.calls,['edit','resume']);
  assert.equal(f.advice.capabilities().socialResumes,1);
  f.rest();assert.equal(await f.cycle(),false);
  for(const port of [{},{companionTurn:()=>null},{companionTurn:()=>({kind:'approach'})},
      {companionTurn:()=>({kind:'reply',replyToMessageId:'wrong'})}]){
    assert.equal(await socialHold(port).cycle(),false);
  }
  for(const mutate of [g=>g.facts.socialRequest.expiresAt=0,g=>g.facts.socialRequest.messageId='different',
    g=>g.facts.world.key='elsewhere',g=>g.execution.pendingCalls=1,g=>g.continuation.suspend()]){
    const g=socialHold(core);
    assert.equal(await g.cycle(async()=>mutate(g)),false);
    assert.deepEqual(g.calls,['edit']);
  }
});
test('installed companion policy carries a live public request into an idle review and rejects bystanders',async t=>{
  const sdk=await import('agent-mc-world/client');
  if(!sdk.companionTurn){assert.equal(await socialHold(sdk).cycle(),false);return;}
  const f=socialHold(sdk);
  assert.equal(await f.cycle(),true);
  for(const change of [g=>g.facts.socialRequest.channel='whisper',g=>g.facts.socialRequest.speaker='Bystander',
    g=>g.facts.socialRequest.expiresAt=g.frame.nowMs,g=>g.facts.decisionStability.route.entities=[],
    g=>g.facts.socialRequest.reply.replyToMessageId='other',g=>g.advice.companions.canSpeak=false]){
    const g=socialHold(sdk);change(g);assert.equal(await g.cycle(),false,String(change));
  }
});
