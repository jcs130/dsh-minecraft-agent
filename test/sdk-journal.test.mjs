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
