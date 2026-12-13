/** Explicit isolated integration test. This starts its own loopback server and one
 * offline client. No user profiles, configurable remote addresses or API keys. */
import { createRequire } from 'node:module';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { Vec3 } from 'vec3';
import { configuredDshPractice } from '../src/harness2.mjs';
import { createDshRecovery } from '../src/harness-recovery.mjs';
import * as learning from 'agent-mc-world/learning';
import { MinecraftAgentClient, MINECRAFT_CLIENT_DEFAULTS, nullLogger } from 'agent-mc-world/client';

const require = createRequire(import.meta.url);
const source = resolve(process.argv[2]);
const worker = JSON.parse(process.env.HARNESS2_TEST_WORKER);
const dataDir = await mkdtemp(join(tmpdir(), 'mc353-loopback-'));
const options = { ...require(join(source, 'config/default-settings.json')), version:'1.21.1',
  host:'127.0.0.1', port:0, 'online-mode':false, 'view-distance':4, logging:false,
  gameMode:0, worldFolder:false, generation:{name:'superflat',options:{middleThickness:62}} };
const server = require(source).createMCServer(options);
let body, recovery, calls=0;
// Method and task counters can have the same epoch and local ID.
const receipts = new Map(), methods = new Map();

// Exercise the actual DSH mc_practice entry with a validated, saved SDK method.
// Only syntax validation and library reads/writes touch the original client.
// Both acquisition trials run in the SDK's isolated resource environment.
async function resourceCheck(config) {
  const methodId='inspect-resource', id='acquire-one-log';
  const code='return (await mc.state()).snapshot.position;';
  const validation=await body.call('mc_script',{name:methodId,code,validate:true});
  const validationRunId=validation.execution.evidence.localId;
  for(let i=0;i<100&&!methods.has(validation.execution.id);i++) await delay(100);
  assert.equal(methods.get(validation.execution.id)?.phase,'validated');
  const saved=await body.call('mc_script',{library:{op:'save',id:methodId,code,parent:null,
    description:'Inspect the local fixture',conditions:['Only in isolated trials'],validationRunId}});
  const {revision}=JSON.parse(saved.text).reference;
  const candidate=[
    'const s=(await mc.state()).snapshot;',
    "if(s.entities.some(e=>e.visible&&e.item?.name==='oak_log'))return mc.do([{skill:'pickup',item:'oak_log'}]);",
    "const b=await bot.blockAt({x:1,y:64,z:0});",
    "if(b?.name==='oak_log')return mc.do([{skill:'collect',block:b.name,count:1}]);",
  ].join('\n');
  let close, proposals=0;
  const tool=await configuredDshPractice({config,dataDir,sessionId:'fixture',runtime:body,
    ctx:{effect:factory=>{close=factory();},llm:{async *stream(request){
      assert.equal(request.sessionId,'harness2:fixture');
      const {stage}=JSON.parse(request.messages[0].content[0].text);
      const reply=stage.startsWith('experience.')?{}:stage.startsWith('select.')?{choice:'A'}:
        {files:{'skills/minecraft-method/scripts/run.js':candidate}};
      proposals++;
      yield {type:'text-delta',text:JSON.stringify(reply)};
      yield {type:'finish',reason:'stop'};
    }}},
    bridge:{async call(name,args){
      assert.equal(name,'mc_script');
      assert.equal(args.library?.op,'read');
      return {structuredContent:await body.call(name,args)};
    }}});
  const execute=args=>tool.execute(args,{signal:new AbortController().signal});
  try {
    const start={op:'start',id,methodId,revision,environment:'resource-acquisition',task:'Gain one oak log in inventory.'};
    const admitted=await execute(start);
    assert.ok(admitted.accepted&&!admitted.terminal&&!admitted.adopted);
    await assert.rejects(execute(start),/already/);
    let row;
    for(let i=0;i<600;i++) {
      await delay(200);
      row=await execute({op:'result',id});
      if(row.result||row.error||row.status==='failed') break;
    }
    assert.equal(row.status,'completed',JSON.stringify([row.status,row.error,row.failure]));
    const {train,holdout,gate,trials,modelCalls}=row.result;
    assert.equal(row.source.revision,revision);
    assert.ok(gate.eligible&&!gate.adopted);
    assert.equal(modelCalls,proposals);
    const gains=c=>[c.baseline.measurements.gained,c.candidate.measurements.gained];
    // The public result labels only holdout cases. The train slot is the first resource fixture.
    const measured={train:gains(train),holdout:holdout.map(c=>[c.caseId,...gains(c)])};
    assert.deepEqual(measured,{train:[0,1],holdout:[['acquire-block',0,1]]});
    console.log('resource proof',JSON.stringify({revision,measured,trials,modelCalls,adopted:gate.adopted}));
  } finally { await close(); }
}

const timeout = setTimeout(()=>{ console.error('Loopback acceptance timed out'); process.exit(1); },240000);
try {
  await once(server,'ready');
  const address = server._server.socketServer.address();
  assert.equal(address.address,'127.0.0.1');
  const cfg = {...structuredClone(MINECRAFT_CLIENT_DEFAULTS), host:address.address, port:address.port,
    version:options.version, username:'RecoveryQA', auth:'offline', enabled:true, viewerPort:0};
  const config = {minecraft:cfg, name:cfg.username, model:'foreground-fixture', harness2:{
    enabled:true, autoRecovery:true, adoptRecovery:true, worker, model:{provider:'fixture', model:'probe-order'} }};
  recovery = createDshRecovery({config, sdk:{learning}, dataDir, sessionId:'isolated', log:console,
    runtime:()=>body, llm:{async *stream(request) {
      calls++;
      assert.equal(request.sessionId,'mc-recovery:isolated');
      const {stage}=JSON.parse(request.messages[0].content[0].text);
      const proposal={files:{'skills/minecraft-method/scripts/params.json':JSON.stringify({order:['horizontal','inspect']})}};
      const reply=stage.startsWith('experience.')?{}:stage.startsWith('select.')?{choice:'A'}:proposal;
      yield {type:'text-delta',text:JSON.stringify(reply)};
      yield {type:'finish',reason:'stop'};
    }}});
  body = new MinecraftAgentClient({cfg, dataDir, agentName:cfg.username, log:nullLogger(),autoAcknowledgeBarriers:true,
    eventObservers:[recovery.observe,e=>{
      if (!e.execution?.terminal) return;
      if (e.type==='minecraft.task') receipts.set(e.execution.id,e.execution);
      if (e.type==='minecraft.method') methods.set(e.execution.id,e.execution);
    }]});
  await body.connect();
  for(let i=0;i<100&&!body.status().connection?.ready;i++) await delay(250);
  assert.ok(body.status().connection?.ready);
  await delay(1500);
  const position=()=>body.currentFacts().observation.position;
  const move=async at=>{
    const accepted=await body.call('mc_do',{steps:[{skill:'goto',at}]});
    const id=accepted.execution?.id;
    assert.ok(id,'Expected an original task ID: '+accepted.text?.slice(0,120));
    for(let i=0;i<240&&!receipts.has(id);i++) await delay(100);
    const terminal=receipts.get(id);
    assert.ok(terminal,'No matching terminal for '+id);
    const step=terminal.evidence.steps[0], e=step.observedEffect;
    console.log('native receipt',JSON.stringify({id,phase:terminal.phase,at,world:e.dimension,
      before:e.before.position,after:e.after.position,changed:e.changed.position,reason:step.why}));
    return terminal.phase;
  };
  const target = dx => {
    const p=position();
    return [Math.floor(p.x)+dx,Math.floor(p.y)+10,Math.floor(p.z)];
  };
  // Deliberately ask about unsupported heights in a fresh, empty flat world.
  // Use different sites, not repeated requests for a blocked target cluster.
  for(const dx of [-6,-16]) assert.equal(await move(target(dx)),'blocked');
  await recovery.idle();
  const method=()=>recovery.snapshot().slots.height.method;
  assert.ok(method() && !method().adopted);
  assert.ok(calls>0 && calls<=6);
  console.log('isolated candidate',JSON.stringify(method()));
  // Foreground policy chooses each fresh horizontal probe. The optimizer has no body port.
  async function probe(dx,expected) {
    const [x,y,z]=target(dx);
    assert.equal(await move([x,y,z]),'blocked');
    const advice=recovery.context();
    assert.equal(advice?.probe.applied,'horizontal');
    assert.equal(await move([x,z]),expected);
  }
  // The cluster follows each blocked target within eight blocks. Allow for the two-block landing radius.
  await probe(12,'completed');assert.equal(method().wins,1);
  await probe(13,'completed');assert.equal(method().adopted,true);
  await probe(14,'completed');
  assert.ok(recovery.snapshot().events.some(e=>e.event==='reused'));
  // Change this disposable server's terrain to make both subsequent routes unavailable.
  // The server adds an enclosure in empty space. No client digging or block placement.
  const p=position();
  for(let x=-2;x<=2;x++) for(let z=-2;z<=2;z++) if(Math.max(Math.abs(x),Math.abs(z))===2) {
    for(let h=0;h<5;h++) await server.setBlock(server.overworld,
      new Vec3(Math.floor(p.x)+x,Math.floor(p.y)+h,Math.floor(p.z)+z),server.registry.blocksByName.bedrock.minStateId);
  }
  await delay(600);
  await probe(13,'blocked');assert.equal(method().losses,1);
  await probe(-12,'blocked');assert.equal(method(),undefined);
  const events=recovery.snapshot().events.map(e=>e.event);
  assert.ok(events.includes('withdrawn'));
  console.log('isolated server proof',JSON.stringify({events,calls,receipts:receipts.size,model:'deterministic fixture'}));
  await resourceCheck({...config,harness2:{...config.harness2,model:{provider:'fixture',model:'resource-proposer'}}});
} catch (error) {
  console.error(error);
  process.exitCode=1;
} finally {
  recovery?.close();
  await body?.disconnect();
  await server.destroy();
  clearTimeout(timeout);
  // Flying Squid also installs a console reader for this standalone process.
  process.exit(process.exitCode ?? 0);
}
