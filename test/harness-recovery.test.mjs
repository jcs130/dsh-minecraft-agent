import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { createDshRecovery } from '../src/harness-recovery.mjs';
import { configuredDshPractice, createDshHarness2Model, practiceRoute } from '../src/harness2.mjs';
import * as learning from 'agent-mc-world/learning';

const scratch = async t => {
  const path = await mkdtemp(join(tmpdir(), 'dsh-recovery-'));
  t.after(() => rm(path, { recursive:true, force:true }));
  return path;
};
function configuration() {
  return { name:'fixture', model:'main', provider:'host', minecraft:{host:'example.invalid'},
    harness2:{ enabled:true, autoRecovery:true, adoptRecovery:true,
      worker:{command:'unused', workspace:'unused'}, model:{provider:'lab', model:'optimizer'} } };
}

test('practice never falls back to main or System 1 and remains opt-in', () => {
  assert.equal(createDshRecovery({config:{}}), undefined);
  const config = configuration();
  assert.deepEqual(practiceRoute(config,'owner'), {
    provider:'lab',model:'optimizer',maxTokens:4096,sessionId:'harness2:owner',
  });
  for (const model of ['main', 'Jev-latest', 'StartLux-Decision-v1.1-2B-Instant', undefined]) {
    config.harness2.model.model = model;
    assert.throws(() => practiceRoute(config,'owner'), /separate/);
  }
});

test('real SDK practice service lists the bounded resource environment without starting a worker', async t => {
  const tool = await configuredDshPractice({ config:configuration(),dataDir:await scratch(t),sessionId:'owner',
    runtime:{tools:()=>[{name:'mc_script'}]},ctx:{llm:{stream(){assert.fail('no model at registration');}},
      effect:factory=>t.after(factory())}});
  const help = await tool.execute({op:'help'},{signal:new AbortController().signal});
  assert.ok(help.environments.some(e=>e.id==='resource-acquisition'));
});

test('isolated resource executor measures 2 → 3 oak logs for a drop and a held-out block', async t => {
  const {practice,fixtures} = learning.createResourceMethodPractice({ directory:await scratch(t),
    binding:{instanceId:'stock',realm:'practice',account:'isolated',agent:'isolated',isolated:true} });
  const candidate = { params:{}, guidance:'Check for a visible drop before a block.',
    code:"const s=(await mc.state()).snapshot; if(s.entities.some(e=>e.visible&&e.item?.name==='oak_log')) return mc.do([{skill:'pickup',item:'oak_log'}]); const b=await bot.blockAt({x:1,y:64,z:0}); if(b?.name==='oak_log')return mc.do([{skill:'collect',block:b.name,count:1}]);" };
  assert.deepEqual(fixtures.map(f=>f.id), ['acquire-dropped-item','acquire-block']);
  for (const fixture of fixtures) {
    const result = await practice.execute({trialId:randomUUID(),methodId:'stock',candidate,fixture,durationMs:5000},
      new AbortController().signal);
    const measured = learning.assessPracticeTrial(result,fixture,practice.binding);
    assert.equal(measured.achieved,true);
    assert.equal(measured.measurements.gained,1);
    assert.equal(result.cleanup,'settled');
  }
});

// Synthetic receipt fixtures only. The SDK runs the replay, scoring and lifecycle.
async function rig(t, approve = true, serverPack = 'none') {
  const config=configuration(), dataDir=await scratch(t);
  config.serverPack=serverPack;
  config.harness2.adoptRecovery=approve;
  let clock=Date.now(), count=0;
  const facts={experience:{scope:{realm:'realm',account:'offline:test',agent:'fixture'}},
    world:{source:'vanilla-login',key:'minecraft:overworld'}};
  const body={journal:{run:'current'},status:()=>({facts,connection:{ready:true}})};
  const train = async ({samples,excluded},signal) => {
    count++;
    const binding={instanceId:'replay',realm:'lab',account:'offline',agent:'lab',isolated:true};
    const {practice,fixtures,baseline}=learning.makeRecoveryReplay(binding,...samples,excluded);
    const order=['horizontal','inspect'];
    for (const fixture of fixtures) {
      const trial=await practice.execute({trialId:randomUUID(),methodId:'case',fixture,durationMs:500,
        candidate:{...baseline,params:{order}}},signal);
      const result=learning.assessPracticeTrial(trial,fixture,binding);
      assert.equal(result.achieved,true);
      assert.equal(result.measurements.distance,null);
    }
    return {order,revision:'a'.repeat(64),calls:0,trials:2};
  };
  const service=createDshRecovery({config, dataDir, sessionId:'owner', now:()=>clock, runtime:()=>body,
    sdk:{learning:{...learning,harnessRecoveryTrainer:()=>train}},llm:{stream(){assert.fail();}},
    log:{info(){},warn(){assert.fail('unexpected host error');}}});
  t.after(()=>service.close());
  function send(id, outcome='fail', opts={}) {
    clock+=300;
    const success=outcome==='ok', moved=success && !opts.still;
    const sample=x=>({position:[x,60,5],inventory:{},at:new Date(clock-50).toISOString()});
    const step={skill:'goto',practiceInput:{horizontal:success||!!opts.horizontal,exact:false},outcome,
      why:success?null:'noStand',observedEffect:{schema:'agent-mc-observed-effect/v1',skill:'goto',
        dimension:opts.world??facts.world.key,at:[20,30,5],before:sample(1),after:sample(moved?20:1),
        changed:{position:moved},goalVerified:false}};
    service.observe({run:'current',type:opts.type??'minecraft.task',contextDelivery:opts.delivery??'deliver',meta:opts.meta,
      execution:{kind:'task',id,terminal:true,phase:opts.phase??(success?'completed':'blocked'),
        evidence:{steps:opts.empty?[]:[step]}}},()=>facts);
  }
  return {service,send,facts,body,count:()=>count,advance:ms=>clock+=ms};
}

test('only the configured body task namespace feeds recovery and disconnect retires advice',async t=>{
  const {service,send,count,body}=await rig(t,false,'qiandengji');
  const task={type:'mymc.task'};
  send('a','fail',task);
  send('wrong'); send('fake','fail',{type:'myother.task'});
  send('history','fail',{...task,delivery:'archive'});
  send('worker','fail',{...task,meta:{workerOwnedExecution:true}});
  assert.equal(service.snapshot().starts.length,0);
  send('b','fail',task);await service.idle();
  assert.equal(count(),1);
  send('try','fail',task);assert.ok(service.context());
  body.status=()=>({connection:{ready:false}});
  service.observe({run:'current',type:'mymc.event'},()=>{throw Error('offline')});
  assert.equal(service.snapshot(),undefined);
});

test('distinct failures launch asynchronously, offline replay stays unadopted, two field wins permit reuse then two losses withdraw', async t => {
  const {service,send,count}=await rig(t);
  send('a');send('a');send('cancel','fail',{phase:'cancelled'});send('empty','fail',{empty:true});
  send('prior','fail',{meta:{priorMap:true}});send('worker','fail',{meta:{workerOwnedExecution:true}});
  send('elsewhere','fail',{world:'other'});
  assert.equal(service.snapshot().starts.length,0);
  send('b');assert.equal(count(),0);await service.idle();assert.equal(count(),1);
  const method=()=>service.snapshot().slots.height.method;
  assert.equal(method().adopted,false);
  send('try0');assert.equal(service.context().probe.applied,'horizontal');
  send('unchanged','ok',{still:true});assert.equal(method().wins,0);
  send('try1');send('win1','ok');send('win1','ok');assert.equal(method().wins,1);
  send('try2');send('win2','ok');assert.equal(method().adopted,true);
  send('reuse');assert.equal(service.context().probe.adopted,true);
  send('loss1','fail',{horizontal:true});send('again');send('loss2','fail',{horizontal:true});
  assert.equal(method(),undefined);assert.equal(service.context(),undefined);
  const events=service.snapshot().events.map(e=>e.event);
  for (const name of ['training','candidate','field-test','adopted','reused','withdrawn']) assert.ok(events.includes(name),name);
});

test('no host approval, stale samples and world changes cannot authorize adoption or carry advice',async t=>{
  const {service,send,facts,advance}=await rig(t,false);
  send('old');advance(901000);send('new');assert.equal(service.snapshot().starts.length,0);
  send('second');await service.idle();
  send('a');send('win1','ok');send('b');send('win2','ok');
  assert.equal(service.snapshot().slots.height.method.adopted,false);
  send('c');assert.ok(service.context());facts.world.key='minecraft:the_nether';
  assert.equal(service.context(),undefined);assert.equal(service.snapshot(),undefined);
  send('d');assert.equal(service.snapshot().starts.length,0);
  service.observe({run:'current',meta:{worldTransition:{}}},()=>facts);
  assert.equal(service.snapshot(),undefined);
  send('e');service.close();await Promise.resolve();
  assert.equal(service.snapshot(),undefined);
});

test('pinned Google worker optimizes probe order against separate replay fixtures via a deterministic DSH stream',
  {skip:!process.env.HARNESS2_TEST_WORKER,timeout:170000},async t=>{
    let calls=0;
    const model=createDshHarness2Model({async *stream(request){
      calls++;
      assert.equal(request.sessionId,'mc-recovery:fixture');
      const {stage}=JSON.parse(request.messages[0].content[0].text);
      const proposal={files:{'skills/minecraft-method/scripts/params.json':JSON.stringify({order:['horizontal','inspect']})}};
      const reply=stage.startsWith('experience.')?{}:stage.startsWith('select.')?{choice:'A'}:proposal;
      yield {type:'text-delta',text:JSON.stringify(reply)};
      yield {type:'finish',reason:'stop'};
    }},practiceRoute(configuration(),'fixture','mc-recovery'),undefined,{recovery:true});
    const trainer=learning.harnessRecoveryTrainer({directory:await scratch(t),model,
      worker:JSON.parse(process.env.HARNESS2_TEST_WORKER)});
    const samples=['first','second'].map(ref=>({kind:'height',ref,options:['inspect','horizontal']}));
    const result=await trainer({id:'recover-'+randomUUID(),scopeKey:'isolated',samples,excluded:[]},new AbortController().signal);
    assert.deepEqual(result.order,['horizontal','inspect']);
    assert.ok(calls>0&&calls<=6);assert.equal(result.calls,calls);assert.ok(result.trials>=6&&result.trials<=8);
  });
