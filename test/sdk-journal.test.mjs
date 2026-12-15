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
