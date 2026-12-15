import test from 'node:test';
import assert from 'node:assert/strict';
import { QIANDENGJI_SERVER_QUERIES as definitions } from 'agent-mc-qiandengji';
import { createJournalResume } from '../src/qiandengji-access.mjs';

function setup(opts={}, cfg={}) {
  const frame = { ready:true, nowMs:10000, execution:{phase:'started', run:'r', generation:2},
    goal:{id:'goal', activation:'armed', phase:'active'},
    facts:{world:{ key:'actual' }, decisionStability:{route:{generation:3},health:20,
      identity:['realm','self',3],sampledAtMs:9800}} };
  const calls = [], inspected = [];
  const reply = {data:{query:'journal',arguments:['mine'],phase:'replied',
    outcomeUnknown:false,reply:{ok:true}}};
  const resume = createJournalResume({
    config:{serverPack:'qiandengji',goal:'An ongoing adventure',autonomy:{mode:'continuous'},...cfg},
    tools:[{name:'mymc_query'}], definitions, current:()=>frame, eligible:()=>true,
    read:async (input,signal)=>{ calls.push(input); assert.ok(signal instanceof AbortSignal);return reply; },
    inspect:(...a)=>inspected.push(a), ...opts
  });
  return {frame, calls, inspected, reply, resume};
}

test('journal resume requires the installed mine query and a continuous self-owned game',()=>{
  for (const x of [{serverPack:'none'}, {goal:''}, {managedGoals:true}, {autonomy:{}},
      {autonomy:{mode:'continuous',readJournalOnResume:false}}, {minecraft:{enabled:false}}])
    assert.equal(setup({},x).resume, undefined);
  for (const x of [{tools:[]},{injected:true},{definitions:[]},
      {definitions:[{id:'journal',matchReply(){},command(){throw Error('unsupported');}}]}])
    assert.equal(setup(x).resume,undefined);
});

test('one safe read, delivered to the normal observer with no extra scheduler or action',async()=>{
  let idle=false;
  const {frame,calls,inspected,reply,resume}=setup({eligible:()=>idle});
  await resume.prepare(frame);idle=true;
  await resume.prepare(frame,AbortSignal.abort());
  for (const edit of [f=>f.ready=false,f=>f.execution.phase='stopped',f=>f.goal.activation='paused',
      f=>f.facts.decisionStability.sampledAtMs=5000,f=>delete f.facts.world.key,
      f=>delete f.facts.decisionStability.identity]) {
    const bad=structuredClone(frame);edit(bad);await resume.prepare(bad);
  }
  assert.equal(calls.length,0);
  await Promise.all([resume.prepare(frame),resume.prepare(frame)]);
  await resume.prepare(frame);
  assert.deepEqual(calls,[{query:'journal',arguments:['mine']}]);
  assert.deepEqual(inspected,[['mymc_query',calls[0],reply]]);
  assert.deepEqual(resume.stats,{reads:1,replies:1,unresolved:0});
  frame.execution.generation++;
  await resume.prepare(frame);
  assert.equal(calls.length,2);
});

test('manual journal receipt suppresses automatic resume, other filters do not',async()=>{
  const {frame,calls,reply,resume}=setup();
  resume.seen(frame,'mymc_query_receipt',reply);
  await resume.prepare(frame);
  assert.equal(calls.length,0);
  frame.goal.id='other';
  resume.seen(frame,'mymc_query',{data:{...reply.data,arguments:['available']}});
  await resume.prepare(frame);
  assert.equal(calls.length,1);
});

test('a late or indeterminate reply cannot become current progress or trigger an automatic retry',async()=>{
  for (const effect of ['throw','sent','world','goal','paused','abort']){
    const ctrl=new AbortController();
    const {frame,resume,inspected,reply}=setup({read:async()=>{
      if(effect==='throw')throw Error('unknown');
      if(effect==='sent')return {data:{...reply.data,phase:'sent',outcomeUnknown:true,requestId:'original'}};
      if(effect==='world')frame.facts.world.key='new';
      if(effect==='goal')frame.goal.id='changed';
      if(effect==='paused')frame.ready=false;
      if(effect==='abort')ctrl.abort();
      return reply;
    }});
    const original=structuredClone(frame);
    await resume.prepare(frame,ctrl.signal);
    await resume.prepare(original);
    assert.deepEqual(resume.stats,{reads:1,replies:0,unresolved:1});
    assert.equal(inspected.length,effect==='sent'?1:0);
    if (effect==='sent')assert.equal(inspected[0][2].data.requestId,'original');
  }
});

function withStage(){
  const x=setup(), {frame,resume}=x, uuid='11111111-2222-3333-4444-555555555555';
  frame.facts.decisionStability.identity[1]=uuid;
  const def=definitions.find(d=>d.id==='journal');
  const task={sourceSystem:'story',sourceId:'story_1',stage:'first_step',acceptedAt:1000,
      readOnly:true,subjectUuid:uuid,worldKey:'actual'};
  const main={kind:'main',id:task.sourceId,currentStage:task.stage,acceptedAt:1000,observedAt:9100,
    phase:'active',journalState:'in_progress'};
  const counts={accepted:1,in_progress:1,sourcesPending:0};
  const reply=filter=>{
    const mine=filter==='mine', args=[filter], sentAtMs=mine?9000:9200;
    return {data:{query:'journal',phase:'replied',arguments:args,generation:'scope:3:test',
      sentAtMs,command:def.command(args),requestId:'query-'+filter,outcomeUnknown:false,
      reply:{ok:true,data:{type:'journal',subjectUuid:uuid,scope:'self',readOnly:true,observedAt:sentAtMs+100,
        filter,counts,storageUncertain:false,total:1,pages:1,items:mine?[task]:[
          {sourceSystem:'offer',journalState:'available',readOnly:true}]}}}};
  };
  const set=(filter,edit=()=>{})=>{
    frame.facts.decision={state:{rpgProgress:filter==='mine'?[main]:[],taskCounts:counts}};
    const result=reply(filter);
    edit(result.data,frame);
    resume.seen(frame,'mymc_query',result);
  };
  return {...x,set};
}

test('an offers page cannot erase the last SDK-backed stage, turn it into current work, or reissue a query',async()=>{
  const {set,frame,resume,calls}=withStage();
  set('mine');
  assert.equal(resume.hint(frame),undefined);
  set('available');
  const hint=resume.hint(frame);
  assert.deepEqual([hint.chapter,hint.stage,hint.historical,hint.sourceRequestId],['story_1','first_step',true,'query-mine']);
  assert.equal(hint.command,undefined);
  assert.deepEqual(frame.facts.decision.state.rpgProgress,[]);
  await resume.prepare(frame);
  assert.equal(calls.length,0);
  set('mine');
  assert.equal(resume.hint(frame),undefined);
});

test('no journal carry after a different run, death, goal, world, timeout, unknown or conflicting evidence',()=>{
  for(const edit of [f=>f.goal.revision=2,f=>f.execution.generation++,f=>f.facts.world.revision=3,
     f=>f.facts.deathLifecycle={phase:'alive',episodeId:2},f=>f.facts.decisionStability.identity[1]='new',
     f=>f.ready=false,f=>f.facts.decision.state.taskCounts.accepted++,f=>f.facts.decision.state.rpgProgress=[{kind:'main'}],
     f=>{f.nowMs=129000; f.facts.decisionStability.sampledAtMs=f.nowMs;}]) {
    const {frame,resume,set}=withStage();set('mine');set('available');
    const changed=structuredClone(frame);edit(changed);
    assert.equal(resume.hint(changed),undefined);
    assert.equal(resume.hint(frame),undefined);
  }
  for(const edit of [d=>d.phase='sent', d=>d.outcomeUnknown=true,d=>d.reply.dataTruncated=true,
     d=>d.reply.data.subjectUuid='new',d=>d.reply.data.items[0].worldKey='bad',d=>d.command='unrelated',
     d=>d.generation='scope:4:test',d=>d.reply.data.storageUncertain=true,
     d=>d.reply.data.items[0].readOnly=false,d=>d.reply.data.observedAt-=10000]){
    const {frame,resume,set}=withStage();set('mine');set('available',edit);
    assert.equal(resume.hint(frame),undefined);
  }
  for(const edit of [d=>d.reply.data.items[0].stage='other', (_d,f)=>f.facts.decision.state.rpgProgress=[],
     (_d,f)=>f.facts.decision.state.rpgProgress[0].verified=true,d=>d.reply.data.pages=2]){
    const {frame,resume,set}=withStage();set('mine',edit);set('available');
    assert.equal(resume.hint(frame),undefined);
  }
});

function storyFrame(){
 const {frame,resume,calls}=setup()
 const id='33739161-a13c-4471-a079-944e34e26c81', command='/mycli world story start city_oath'
 frame.facts.decisionStability.identity[1]=id
 frame.facts.decision={state:{rpgProgress:[],taskCounts:{accepted:0}}}
 const counts={accepted:0,in_progress:0,blocked:0,paused:0,ready_to_turn_in:0,ready_to_claim:0,
    reward_uncertain:0,sourcesPending:0}
 const node={kind:'chapter',enrolled:false,tracking:false,parentId:'mainline'}
 const tree={id:'mainline',sourceSystem:'story',state:'available',enrolled:false,tracking:true,
   target:3,progress:1,nextCommand:command,nodes:[
   {...node,id:'early',sourceId:'early',requires:[],state:'complete'},
   {...node,id:'city_oath',sourceId:'city_oath',title:'do not copy this message',requires:['early'],
    state:'available',detailsCommand:'/mycli world story info city_oath',nextCommand:command},
   {...node,id:'later',sourceId:'later',requires:['city_oath'],state:'locked'}]}
 const q={schemaVersion:1,type:'journal',readOnly:true,filter:'story',scope:'self',subjectUuid:id,
    page:1,pages:1,total:3,counts,items:[],storageUncertain:false,observedAt:9890,tree}
 const data={requestId:'query-staged',phase:'replied',query:'journal',arguments:['story'],
    command:definitions.find(x=>x.id==='journal').command(['story']),generation:'body:3',
    sentAtMs:9900,outcomeUnknown:false,reply:{ok:true,data:q}}
 return {data,q,frame,tree,resume,calls,see:()=>resume.seen(frame,'mymc_query',{data})}
}
test('a personal story tree offers a read-only next chapter without synthesizing acceptance or a command',()=>{
 const x=storyFrame()
 x.see()
 const view=x.resume.available(x.frame)
 assert.equal(view.chapter,'city_oath')
 assert.equal(view.accepted,false)
 assert.equal(view.sourceRequestId,'query-staged')
 assert.doesNotMatch(JSON.stringify(view),/do not copy|mycli/)
 assert.equal(x.resume.hint(x.frame),undefined)
 assert.deepEqual(x.calls,[])
 x.data.outcomeUnknown=true
 x.see()
 assert.equal(x.resume.available(x.frame),undefined)
})
test('reject uncertain, cross-owner, conflicting or out-of-date chapter evidence',()=>{
 for(const change of [x=>x.data.generation='body:4',x=>x.data.reply.dataTruncated=true,x=>x.data.phase='sent',
    x=>x.data.reused=true,x=>x.data.arguments=['mine'],x=>x.data.command+=' extra',x=>x.q.subjectUuid='someone',
    x=>x.q.counts.accepted=1,x=>x.q.counts.sourcesPending=1,x=>x.q.storageUncertain=true,x=>x.q.items.push({}),
    x=>x.tree.nodes[1].requires=['later'],x=>x.tree.nodes[2].state='available',x=>x.tree.nodes[1].price=3,
    x=>x.tree.nodes[1].enrolled=true,x=>x.tree.nodes[1].id='later',x=>x.tree.nextCommand+=' extra',
    x=>x.tree.nodes[1].nextCommand+=' extra',x=>x.tree.nodes[1].tracking=true,x=>x.q.total=12]){
   const x=storyFrame();change(x);x.see()
   assert.equal(x.resume.available(x.frame),undefined,change.toString())
 }
 for(const edit of [f=>f.facts.world.key='new',f=>f.execution.run='away',f=>f.goal.revision=4,
   f=>f.facts.decision.state.rpgProgress.push({kind:'main',phase:'active'}),f=>f.ready=false,
   f=>{f.nowMs+=45000;f.facts.decisionStability.sampledAtMs=f.nowMs}]){
   const x=storyFrame();x.see();edit(x.frame)
   assert.equal(x.resume.available(x.frame),undefined)
 }
})

import {currentTrialView,partyNeedsAttention} from '../src/qiandengji-access.mjs'
test('read current trial from SDK evidence only, without authorizing automatic actions or assuming a win',()=>{
 const facts={world:{key:'test:one'},decision:{state:{currentTrial:{worldKey:'test:one',
   source:'MC_TRIAL_STATE',status:'observed',fresh:true,requiresStatusRead:false,query:'trial.status',
   participant:true,active:true,observedAtMs:20000,floor:3,revision:12,run:'own-test',
   remainingMobs:0,floorCleared:true,party:{presentPlayers:2,presentCompanions:1},
   guidance:{source:'server',automaticExecution:false,reason:'wait_next_floor',nextCommand:'do not execute'}},
   rpgProgress:[{kind:'trial',floor:3,runId:'own-test',observedAt:20000,verified:false}]}}}
 const v=currentTrialView(facts,20000)
 assert(v.intermission&&v.participant)
 assert.equal(v.players,2)
 assert.doesNotMatch(JSON.stringify(v),/do not execute|own-test/)
 for(const change of [{participant:false},{active:false},{fresh:false},{requiresStatusRead:true},
   {worldKey:'elsewhere'},{revision:0},{run:'different'},{floor:4},{observedAtMs:20201}]){
   const f=structuredClone(facts)
   Object.assign(f.decision.state.currentTrial,change)
   assert.equal(currentTrialView(f,20000),undefined)
 }
 assert.equal(currentTrialView(facts,80001),undefined)
 facts.decision.state.currentTrial.remainingMobs=1
 assert.equal(currentTrialView(facts,20000).intermission,false)
 facts.decision.state.rpgProgress[0].verified=true
 assert.equal(currentTrialView(facts,20000),undefined)
})
test('a passive roster alone does not hide journal or memory, pending party actions retain priority',()=>{
 const now=125000
 const base={phase:'trial',at:now,partnerReady:true}
 assert.equal(partyNeedsAttention(base,now),false)
 assert.equal(partyNeedsAttention({...base,phase:'status',noticeAt:1000},now),false)
 for(const change of [{noticeAt:now},{at:now-4000},{gather:{}},{verifyNotice:true},{afterTravel:true},
   {phase:'participating'},{permit:'p'},{replyPermit:'r'},{phase:'check-only'},{partnerReady:false},
   {phase:'approach'},{travel:{}},{preparation:{}}])assert(partyNeedsAttention({...base,...change},now))
})

function pairedStage(edit=()=>{},kind='combat_role',next='/mycli profession list') {
  const x=withStage();
  x.set('mine',(d,f)=>{
    const q=d.reply.data, main=q.items[0], s=f.facts.decision.state, r=s.rpgProgress[0];
    Object.assign(q,{schemaVersion:1,page:1,total:2});
    Object.assign(q.counts,{accepted:2,in_progress:2});
    Object.assign(main,{itemId:'story:story_1',taskKey:'story:story_1',state:'active',phase:'active',
      journalState:'in_progress',reason:'observed',nextCommand:next,
      stages:[{current:true,id:main.stage,done:false,kind,nextCommand:next}]});
    r.next=next;
    const runId='abcdef01-1111-2222-3333-444444444444';
    q.items.unshift({sourceSystem:'contract',sourceId:'survey',itemId:'contract:survey',
      taskKey:'contract:survey:'+runId,runId,phase:'active',state:'active',reason:'observed',
      journalState:'in_progress',stage:1,progress:0,target:16,readOnly:true,nextCommand:'/mycli guild status'});
    s.rpgProgress.push({kind:'contract',id:'survey',runId,phase:'active',journalState:'in_progress',
      stage:1,progress:0,target:16,next:'/mycli guild status',observedAt:q.observedAt});
    edit(q,s,d);
  });
  return x;
}
test('a complete personal journal retains one main stage beside a verified SDK contract in either order',()=>{
  for(const [kind,next,query] of [
    ['combat_role','/mycli profession list','profession.status'],
    ['combat_ready','/mycli skills list','skills.status'],
    ['contract','/mycli tasks info starter','journal'],
    ['trial_floor','/mycli goto arena','trial.status'],
  ]){
    const {frame,resume,calls,set}=pairedStage(q=>q.items.reverse(),kind,next);
    const p=resume.current(frame);
    assert.equal(p?.query,query);
    assert.equal(p?.activeTasks,2);
    assert.equal(p?.sourceRequestId,'query-mine');
    assert.equal(JSON.stringify(p).includes('/mycli'),false);
    assert.equal(resume.hint(frame),undefined);
    assert.equal(calls.length,0);
    set('available');
    assert.equal(resume.current(frame),undefined);
    assert.equal(resume.hint(frame)?.historical,true);
  }
});
test('parallel journal advice rejects partial, stale, mismatched or unrelated evidence',()=>{
  for(const edit of [
    q=>q.items.pop(),q=>q.items[0].subjectUuid='foreign',q=>q.items[0].worldKey='different',
    q=>q.items[0].issuer='someone',q=>q.items[0].runId='forged',q=>q.counts.blocked=1,
    q=>q.items[1].stages[0].done=true,q=>q.items[1].stages[0].nextCommand='/mycli profession choose abc',
    q=>q.items[1].stages.push({...q.items[1].stages[0]}),q=>q.items[1].stages[0].kind='constructor',
    (_,s)=>s.rpgProgress[1].progress=5,(_,s)=>s.rpgProgress[1].observedAt--,
    (_,s)=>s.rpgProgress[1].verified=true,(_,s)=>s.rpgProgress[0].next='unexpected',
    (_,s)=>s.rpgProgress[0].worldKey='other',(_,s,d)=>d.reused=true,(_,s,d)=>d.partialReply=true,
  ]){
    const {resume,frame}=pairedStage(edit);
    assert.equal(resume.current(frame),undefined,edit.toString());
  }
  for(const change of [f=>f.facts.decision.state.rpgProgress[0].currentStage='later',
    f=>f.facts.world.key='changed',f=>f.goal.activation='paused',f=>f.facts.decision.state.taskCounts.in_progress--,
    f=>f.facts.decisionStability.route.generation++,f=>f.nowMs+=120000]){
    const {resume,frame}=pairedStage();
    change(frame);
    assert.equal(resume.current(frame),undefined);
  }
});

test('a guild status stage separates the required contract from the real active run without suggesting a write',()=>{
  function guild(edit=()=>{}){
    return pairedStage((q,s,d)=>{
      q.items[1].stages[0].contractId='starter_equipment';
      edit(q,s,d);
    },'contract','/mycli guild status');
  }
  const {resume,frame,calls}=guild();
  const hint=resume.current(frame);
  assert.equal(hint?.requiredContract,'starter_equipment');
  assert.deepEqual(hint?.activeContract,{id:'survey',progress:0,target:16});
  assert.equal(hint?.query,'journal');
  assert.equal(/\/mycli|abandon|claim|runId/.test(JSON.stringify(hint)),false);
  assert.deepEqual(calls,[]);
  for(const edit of [
    q=>delete q.items[1].stages[0].contractId,q=>q.items[1].stages[0].contractId='visit town',
    q=>q.items[1].stages[0].contractId='x'.repeat(65),
    (q,s)=>{q.items[0].target=s.rpgProgress[1].target=0;},
    (q,s)=>{q.items[0].progress=s.rpgProgress[1].progress=-1;},
    (q,s)=>{q.items[0].progress=s.rpgProgress[1].progress=16;},
  ]){
    const x=guild(edit);
    assert.equal(x.resume.current(x.frame),undefined,edit.toString());
  }
  for(const mutate of [
    rs=>rs.pop(),rs=>rs[1].runId='other',rs=>rs[1].verified=true,rs=>rs[1].progress++,
    rs=>rs[1].next='changed',rs=>rs[1].expiresAt=1,rs=>rs[1].observedAt++,rs=>rs[1].blockedBy='server',
    rs=>rs[1].worldKey='other',rs=>rs[1].id='another',
  ]){
    const x=guild();
    mutate(x.frame.facts.decision.state.rpgProgress);
    assert.equal(x.resume.current(x.frame),undefined,mutate.toString());
  }
  const same=guild(q=>q.items[1].stages[0].contractId='survey');
  assert.equal(same.resume.current(same.frame)?.requiredContract,'survey');
  assert.notEqual(same.resume.current(same.frame)?.guidance,hint?.guidance);
});
