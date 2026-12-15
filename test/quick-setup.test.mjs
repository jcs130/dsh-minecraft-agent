import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,readdir,rm,rmdir,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {createQuickSetup,attachQuickSetup,setupFields} from '../src/quick-setup.mjs';
import {conversationDirectory} from '../src/profile-settings.mjs';
import { mountFixtureHostConnection } from './fixtures/dsh-connection.mjs';
const profileRequire=createRequire(resolve(process.env.MC_DSH_PROFILE??'.','package.json'));
const adapterRequire=createRequire(profileRequire.resolve('@jcs130/dsh-minecraft-agent/package.json'));
const {parseMinecraftServerAddress}=await import(pathToFileURL(adapterRequire.resolve('agent-mc-world/client')));

const input={address:'example.test:25565',username:'DemoAgent',auth:'offline',version:'1.21.1',goal:''};
test('new survival game starts one continuous End objective and never auto-connects on installation',async t=>{
  const f=await fixture(t);
  const saved=await f.setup.save(input);
  assert.equal(f.launches.length,0);
  assert.equal(saved.fields.goalMode,'server');
  assert.equal(saved.fields.serverMode,'auto');
  assert.equal(saved.fields.autoConnectOnStartup,false);
  f.setup.connect();await settled(f.setup);
  const [c]=f.launches;
  assert.equal(f.launches.length,1);
  assert.match(c.goal,/通关末地/);assert.match(c.goal,/末影龙/);assert.doesNotMatch(c.goal,/千灯纪|mymc_/);
  assert.equal(c.serverPack,'none');assert.equal(c.tools.profile,'full');assert.equal(c.managedGoals,false);
  assert.equal(c.autonomy.mode,'continuous');assert.equal(c.autonomousWake,true);
  assert.equal(c.minecraft.reconnectMode,'persistent');assert.equal(c.minecraft.loginConfirmation,undefined);
  await f.setup.stop();const other=await createQuickSetup(f.options);t.after(()=>other.close());
  other.resume();assert.equal(f.launches.length,1);
  other.connect();await settled(other);assert.equal(f.launches[1].goal,c.goal);
  assert.equal(f.launches[1].dataDir,c.dataDir);
});
test('Qiandengji is exact-address or explicit only, and returning to the same card restores the correct world',async t=>{
  const f=await fixture(t);
  const special={...input,address:'MICRO.kangqiang.site:25702'};
  const state=await f.setup.save(special);
  const restart=await createQuickSetup(f.options);t.after(()=>restart.close());
  restart.connect();await settled(restart);
  const [c]=f.launches;
  assert.equal(c.serverPack,'qiandengji');assert.match(c.goal,/RPG/);
  assert.match(c.goal,/技能/);assert.match(c.goal,/社交/);assert.doesNotMatch(c.goal,/末影龙|鸣人/);
  assert.equal(c.minecraft.loginConfirmation,'mc-auth-success');assert.equal(c.minecraft.preserveLoginName,true);
  assert.equal(c.minecraft.username,input.username);assert.equal(c.tools.profile,'full');
  assert.equal(c.autonomy.mode,'continuous');assert.equal(c.context.receiptChars,6500);
  await restart.stop();
  for(const address of ['micro.kangqiang.site:25565','micro.kangqiang.site.invalid:25702','other.test']){
    await restart.configure({...input,characterId:state.fields.characterId,address});await settled(restart);
    const plain=f.launches.at(-1);assert.equal(plain.serverPack,'none');assert.match(plain.goal,/末影龙/);
    assert.notEqual(plain.dataDir,c.dataDir);assert.equal(plain.minecraft.loginConfirmation,undefined);
    await restart.stop();
  }
  await restart.configure(special);await settled(restart);assert.equal(f.launches.at(-1).goal,c.goal);
  await restart.stop();
  await restart.configure({...special,serverMode:'none'});await settled(restart);
  assert.equal(f.launches.at(-1).serverPack,'none');assert.match(f.launches.at(-1).goal,/末影龙/);
  await restart.stop();
  await restart.configure({...input,serverMode:'qiandengji'});await settled(restart);
  assert.equal(f.launches.at(-1).serverPack,'qiandengji');
});
test('explicit manual, bounded custom, and single driver policy survive the new defaults',async t=>{
  const f=await fixture(t,{managedGoalsAvailable:()=>true});
  await f.setup.configure(input);await settled(f.setup);await f.setup.stop();
  await f.setup.configure({...input,goal:'inspect the pond'});await settled(f.setup);
  assert.equal(f.launches.at(-1).autonomy.mode,'bounded');assert.equal(f.launches.at(-1).goal,'inspect the pond');
  await f.setup.stop();
  await f.setup.configure({...input,goalMode:'manual'});await settled(f.setup);
  assert.equal(f.launches.at(-1).goal,undefined);assert.equal(f.launches.at(-1).autonomousWake,false);
  await f.setup.stop();
  await assert.rejects(f.setup.save({...input,goalMode:'custom'}),/填写/);
  await assert.rejects(f.setup.save({...input,serverMode:'bogus'}),/无效/);
  await assert.rejects(f.setup.save({...input,goalMode:'server',managedGoals:true}),/托管派工/);
  await assert.rejects(f.setup.save({...input,serverMode:'qiandengji',managedGoals:true}),/托管派工/);
});
test('an older account without mode metadata stays idle after upgrade, even on the official address', async t=>{
  const f=await fixture(t),address='micro.kangqiang.site:25702';
  await f.setup.save({...input,address,serverMode:'none',goalMode:'manual',toolProfile:'lean'});
  const path=join(f.directory,'quick-setup.json'),v=JSON.parse(await readFile(path,'utf8'));
  delete v.config.serverMode;delete v.config.goalMode;await writeFile(path,JSON.stringify(v));
  const old=await createQuickSetup(f.options);t.after(()=>old.close());
  assert.equal(old.snapshot().fields.goalMode,'manual');
  await old.configure({...input,address});await settled(old);
  assert.equal(f.launches[0].serverPack,'none');assert.equal(f.launches[0].goal,undefined);
  assert.equal(f.launches[0].autonomy.mode,'bounded');assert.equal(f.launches[0].tools.profile,'lean');
});
test('first-run defaults to server negotiation and preserves explicit versions including 1.21.11',()=>{
  assert.equal(setupFields({...input,version:undefined},parseMinecraftServerAddress).version,'auto');
  for(const version of ['1.21.1','1.21.11','26.1','auto'])
    assert.equal(setupFields({...input,version},parseMinecraftServerAddress).version,version);
  assert.throws(()=>setupFields({...input,version:'../1.21.1'},parseMinecraftServerAddress),/INVALID_VERSION/);
});

test('connect and stop in the same tick cannot re-enable auto-connect on restart',async t=>{
  const f=await fixture(t);
  await f.setup.save({...input,autoConnectOnStartup:true});
  f.setup.connect();
  assert.equal((await f.setup.stop()).phase,'configured');
  const recovered=await createQuickSetup(f.options);
  t.after(()=>recovered.close());
  recovered.resume();
  assert.equal(recovered.snapshot().phase,'configured');
  assert.equal(f.launches.length,0);
});

test('a rejected teardown retains its only handle and blocks relaunch until an explicit stop succeeds',async t=>{
  let launches=0,attempts=0;
  const {setup}=await fixture(t,{launch(){
    launches++;
    return {ready:Promise.resolve(),async dispose(){if(++attempts===1)throw Error('fixture failure');}};
  }});
  await setup.configure(input);
  assert.equal((await settled(setup)).phase,'enabled');
  await assert.rejects(setup.stop(),/STOP_UNCONFIRMED/);
  assert.equal(setup.snapshot().phase,'stop-failed');
  assert.throws(()=>setup.connect(),/停止/);
  await assert.rejects(setup.save(input),/SETUP_BUSY/);
  assert.equal((await setup.stop()).phase,'configured');
  assert.equal(attempts,2);
  assert.equal(launches,1);
});

test('ending during launch waits for the pending body and disposes it once',async t=>{
  let enter,release,disposed=0;
  const entered=new Promise(r=>enter=r);
  const pending=new Promise(r=>release=r);
  const {setup}=await fixture(t,{async launch(){
    enter();await pending;
    return {ready:Promise.resolve(),async dispose(){disposed++;}};
  }});
  await setup.configure(input);await entered;
  const stopped=setup.stop();
  assert.throws(()=>setup.connect(),/停止/);
  release();
  assert.equal((await stopped).phase,'configured');
  assert.equal(disposed,1);
});
async function fixture(t,overrides={}) {
  const directory=await mkdtemp(join(tmpdir(),'dsh-mc-setup-')),launches=[],models=[];let disposed=0,nextPort=18000;
  const options={directory,parseAddress:parseMinecraftServerAddress,selection:()=>({provider:'existing-dsh',model:'existing-model',reasoningEffort:'high'}),
    modelInfo:async(p,m)=>{models.push([p,m]);return{context:{contextWindow:262144}};},allocatePort:async()=>++nextPort,
    launch:config=>{launches.push(config);return{ready:Promise.resolve(),async dispose(){disposed++;}};},...overrides};
  const setup=await createQuickSetup(options);
  t.after(async()=>{await setup.close();await rm(directory,{recursive:true,force:true});});
  return{setup,options,directory,launches,models,disposed:()=>disposed};
}
async function settled(setup){for(let i=0;i<100&&setup.snapshot().phase==='opening';i++)await new Promise(r=>setTimeout(r,2));return setup.snapshot();}

test('fresh profile setup only reads metadata; install does not create data, a session, game or inference',async t=>{
  const f=await fixture(t);assert.equal(f.setup.snapshot().phase,'unconfigured');f.setup.resume();
  assert.deepEqual(await readdir(f.directory),[]);assert.deepEqual(f.launches,[]);assert.deepEqual(f.models,[]);
  assert.deepEqual(f.setup.snapshot().model,{provider:'existing-dsh',model:'existing-model'});
});

test('managed opt-in saves without launching and reconnects the same account and model without separate configuration', async t => {
  const f = await fixture(t, { managedGoalsAvailable: () => true });
  const saved = await f.setup.save({ ...input, managedGoals: true });
  assert.equal(saved.managedGoalsAvailable, true);
  assert.equal(saved.fields.managedGoals, true);
  assert.deepEqual(f.launches, []);
  assert.deepEqual(f.models, []);
  const { config } = JSON.parse(await readFile(join(f.directory, 'quick-setup.json'), 'utf8'));
  assert.equal(config.managedGoals, true);
  assert.deepEqual((await readdir(config.dataDir)).sort(), ['character.json', 'connection-state.json', 'persona.md']);
  await f.setup.save({ ...input, address: 'another.example.test:25565' });
  assert.equal(f.setup.snapshot().fields.managedGoals, false);
  await f.setup.configure(input);
  const connected = await settled(f.setup);
  assert.equal(connected.phase, 'enabled');
  assert.equal(connected.fields.managedGoals, true);
  assert.equal(f.launches.length, 1);
  const [active] = f.launches;
  assert.equal(active.managedGoals, true);
  assert.equal(active.dataDir, config.dataDir);
  assert.equal(active.sessionKey, config.sessionKey);
  assert.equal(active.minecraft.username, input.username);
  assert.equal(active.provider, 'existing-dsh');
  assert.equal(active.model, 'existing-model');
});

test('managed opt-in requires an assembled core and a missing bundle on restore does not launch or silently switch modes', async t => {
  let hasBundle = false;
  const f = await fixture(t, { managedGoalsAvailable: () => hasBundle });
  assert.equal(f.setup.snapshot().managedGoalsAvailable, false);
  await assert.rejects(f.setup.save({ ...input, managedGoals: true }), /包含托管核心/);
  await assert.rejects(f.setup.configure({ ...input, managedGoals: 'true' }), /配置无效/);
  assert.deepEqual(f.launches, []);
  assert.deepEqual(f.models, []);
  assert.deepEqual(await readdir(f.directory), []);
  hasBundle = true;
  await f.setup.configure({ ...input, managedGoals: true });
  await settled(f.setup);
  await f.setup.close();
  hasBundle = false;
  const recovered = await createQuickSetup(f.options);
  t.after(() => recovered.close());
  recovered.resume();
  assert.equal(recovered.snapshot().phase, 'configured');
  assert.equal(f.launches.length, 1);
  recovered.connect();
  const rejected = await settled(recovered);
  assert.equal(rejected.phase, 'failed');
  assert.match(rejected.error, /包含托管核心/);
  assert.equal(rejected.fields.managedGoals, true);
  assert.equal(f.launches.length, 1);
  assert.equal(f.models.length, 1);
  await recovered.configure({ ...input, managedGoals: false });
  assert.equal((await settled(recovered)).phase, 'enabled');
  assert.equal(f.launches[1].managedGoals, false);
});

test('new quick setup uses a finite budget even when idle wake alone is requested',async t=>{
  const f=await fixture(t);
  const fields={...input,goal:'Find companions'};
  const saved=await f.setup.save(fields);
  assert.equal(saved.fields.continuousAutonomy,false);
  assert.equal(saved.fields.autonomousWake,false);
  assert.equal(f.launches.length,0);
  await f.setup.configure({...fields,autonomousWake:true});
  const state=await settled(f.setup);
  assert.equal(state.phase,'enabled');
  assert.equal(state.fields.continuousAutonomy,false);
  assert.equal(state.fields.autonomousWake,false);
  assert.equal(f.launches[0].autonomy.mode,'bounded');
  assert.equal(f.launches[0].autonomousWake,false);
  const {config}=JSON.parse(await readFile(join(f.directory,'quick-setup.json'),'utf8'));
  assert.equal(config.autonomy.mode,'bounded');
  assert.equal(config.autonomousWake,false);
});

test('continuous versus bounded autonomy survives host recovery without a new account or conversation',async t=>{
  const f=await fixture(t);
  await f.setup.configure({...input,goal:'自主生存',continuousAutonomy:false});await settled(f.setup);
  const original=f.launches.at(-1);assert.equal(original.autonomy.mode,'bounded');
  await f.setup.close();
  const recovered=await createQuickSetup(f.options);t.after(()=>recovered.close());
  recovered.resume();assert.equal(f.launches.length,1);assert.equal(recovered.snapshot().phase,'configured');
  recovered.connect();await settled(recovered);
  assert.equal(f.launches.length,2);assert.equal(f.launches.at(-1).autonomy.mode,'bounded');assert.equal(recovered.snapshot().fields.continuousAutonomy,false);
  await recovered.stop();
  await recovered.configure({...input,goal:'自主生存',continuousAutonomy:true});await settled(recovered);
  const continued=f.launches.at(-1);assert.equal(continued.autonomy.mode,'continuous');
  assert.equal(continued.dataDir,original.dataDir);assert.equal(continued.sessionKey,original.sessionKey);
});

test('generic Mineflayer servers need no password, login commands or server-specific capability pack',async t=>{
  const f=await fixture(t);await f.setup.configure(input);await settled(f.setup);
  const config=f.launches[0];assert.equal(config.serverPack,'none');assert.equal(config.minecraft.auth,'offline');
  assert.equal(config.minecraft.loginConfigFile,undefined);assert.equal(f.setup.snapshot().fields.hasLoginPassword,false);
  assert.deepEqual((await readdir(config.dataDir)).sort(),['character.json','connection-state.json','persona.md']);
  await f.setup.stop();await f.setup.configure({...input,auth:'microsoft',username:'microsoft-fixture@example.test'});await settled(f.setup);
  assert.equal(f.launches[1].minecraft.auth,'microsoft');assert.equal(f.launches[1].minecraft.loginConfigFile,undefined);
});
test('first-run input uses the core address parser and rejects command or credential URLs',()=>{
  assert.equal(setupFields({...input,address:'[::1]:25566'},parseMinecraftServerAddress).port,25566);
  for(const bad of [{address:'https://user:password@example.test'}, {username:'other;command'}, {version:'javascript:bad'}, {auth:'auto'}, {loginPassword:'space password'}, {name:42}])
    assert.throws(()=>setupFields({...input,...bad},parseMinecraftServerAddress));
});
test('explicit connect reuses DSH model/effort, true context limit and a stable private account scope',async t=>{
  let port=18000;const f=await fixture(t,{allocatePort:async()=>++port});
  await f.setup.configure({...input,goal:'Find a safe home',loginPassword:'private-fixture-secret'});
  const state=await settled(f.setup);assert.equal(state.phase,'enabled');assert.equal(state.gameReady,false);assert.equal(f.launches.length,1);
  const c=f.launches[0];assert.equal(c.provider,'existing-dsh');assert.equal(c.model,'existing-model');assert.equal(c.reasoningEffort,'high');assert.equal(c.contextTokens,262144);
  assert.notEqual(c.consolePort,c.minecraft.viewerPort);assert.equal(c.minecraft.enabled,true);assert.equal(c.minecraft.version,'1.21.1');assert.equal(c.minecraft.auth,'offline');assert.equal(c.serverPack,'none');
  const saved=await readFile(join(f.directory,'quick-setup.json'),'utf8');assert.ok(!saved.includes('private-fixture-secret'));
  assert.ok(!JSON.stringify(state).includes('private-fixture-secret'));assert.ok(!JSON.stringify(state).includes(f.directory.replaceAll('\\','\\\\')));
  assert.equal(state.fields.hasLoginPassword,true);assert.equal((await readFile(join(c.dataDir,'server-login.password'),'utf8')),'private-fixture-secret');
  await assert.rejects(f.setup.configure(input),/SETUP_BUSY/);assert.equal(f.launches.length,1);
});
test('autonomous wake is opt-in and auto-start never clears a manual disconnect',async t=>{
  const f=await fixture(t);
  await f.setup.configure({...input,goal:'Find companions'});
  await settled(f.setup);
  assert.equal(f.launches[0].autonomousWake,false);
  await f.setup.stop();
  await f.setup.configure({...input,goal:'Find companions',continuousAutonomy:true,autoConnectOnStartup:true,autonomousWake:true});
  await settled(f.setup);
  assert.equal(f.launches[1].autonomousWake,true);
  await f.setup.close();
  const file=join(f.launches[1].dataDir,'connection-state.json');
  const pause=JSON.stringify({schema:'mc-host-connection/v1',paused:true});
  await writeFile(file,pause);
  const next=await createQuickSetup(f.options);
  t.after(()=>next.close());
  assert.equal(next.snapshot().fields.continuousAutonomy,true);
  assert.equal(next.snapshot().fields.autonomousWake,true);
  next.resume();
  assert.equal((await settled(next)).phase,'configured');
  assert.equal(f.launches.length,2);
  assert.equal(await readFile(file,'utf8'),pause);
  next.connect();await settled(next);
  assert.equal(f.launches.length,3);
  assert.equal(JSON.parse(await readFile(file,'utf8')).paused,false);
  assert.equal(f.launches.at(-1).autonomy.mode,'continuous');
  assert.equal(f.launches.at(-1).autonomousWake,true);
  await next.stop();
  const saved=await next.save({...input,goal:'Find companions',continuousAutonomy:false});
  assert.equal(saved.fields.autonomousWake,false);
});

test('restart keeps original data/session scope and defaults to no auto-connect unless opted in',async t=>{
  const f=await fixture(t);await f.setup.configure({...input,loginPassword:'another-secret'});await settled(f.setup);const old=f.launches[0];await f.setup.close();
  const calls=[];const next=await createQuickSetup({...f.options,selection:()=>({provider:'new-default',model:'new-model'}),launch:c=>{calls.push(c);return{ready:Promise.resolve(),async dispose(){}};}});
  t.after(()=>next.close());assert.equal(calls.length,0);
  next.resume();assert.equal(calls.length,0);assert.equal(next.snapshot().phase,'configured');
  next.connect();await settled(next);
  assert.equal(calls.length,1);assert.equal(calls[0].dataDir,old.dataDir);assert.equal(calls[0].provider,'new-default');assert.equal(calls[0].model,'new-model');assert.equal(calls[0].reasoningEffort,undefined);
  assert.equal(next.snapshot().fields.hasLoginPassword,true);assert.ok(!JSON.stringify(next.snapshot()).includes('another-secret'));
  await next.stop();await next.configure({...input,autoConnectOnStartup:true});await settled(next);assert.equal(calls.length,2);
  await next.close();
  const autoCalls=[];const optedIn=await createQuickSetup({...f.options,selection:()=>({provider:'new-default',model:'new-model'}),launch:c=>{autoCalls.push(c);return{ready:Promise.resolve(),async dispose(){}};}});
  t.after(()=>optedIn.close());optedIn.resume();await settled(optedIn);assert.equal(autoCalls.length,1);
});

test('reconfiguration preserves the same identity scope and isolates a different account without inheriting its password',async t=>{
  const f=await fixture(t);await f.setup.configure({...input,loginPassword:'private-scope-secret'});await settled(f.setup);
  const first=f.launches[0];await f.setup.stop();await f.setup.configure(input);await settled(f.setup);
  assert.equal(f.launches[1].dataDir,first.dataDir);assert.equal(f.setup.snapshot().fields.hasLoginPassword,true);
  await f.setup.stop();await f.setup.configure({...input,username:'OtherAgent'});await settled(f.setup);
  assert.notEqual(f.launches[2].dataDir,first.dataDir);assert.equal(f.launches[2].minecraft.loginConfigFile,undefined);
  assert.equal(f.setup.snapshot().fields.hasLoginPassword,false);
});

test('corrupt or mismatched saved setup stays unknown and cannot auto-connect to an unshown identity or path',async t=>{
  const f=await fixture(t);await f.setup.configure(input);await settled(f.setup);await f.setup.close();
  const file=join(f.directory,'quick-setup.json'),saved=JSON.parse(await readFile(file,'utf8'));
  for(const broken of [{...saved,fields:null},{...saved,config:{...saved.config,dataDir:resolve(f.directory,'..')}},
    {...saved,config:{...saved.config,minecraft:{...saved.config.minecraft,username:'DifferentAgent'}}}]){
    await writeFile(file,JSON.stringify(broken));const before=f.launches.length;
    const restored=await createQuickSetup(f.options);t.after(()=>restored.close());restored.resume();
    assert.equal(restored.snapshot().phase,'failed');assert.equal(restored.snapshot().fields,null);assert.equal(f.launches.length,before);
    assert.equal(await readFile(file,'utf8'),JSON.stringify(broken));
  }
});
test('missing DSH model refuses to persist/launch and a startup failure is sanitized, finite and explicitly retryable',async t=>{
  const missing=await fixture(t,{selection:()=>undefined});await assert.rejects(missing.setup.configure(input),/DSH.*模型/);assert.equal(missing.launches.length,0);assert.deepEqual(await readdir(missing.directory),[]);
  let attempts=0;const bad=await fixture(t,{launch:()=>{attempts++;throw Error('Authorization: Bearer private-fixture-secret');}});
  await bad.setup.configure(input);const state=await settled(bad.setup);assert.equal(state.phase,'failed');assert.ok(!state.error.includes('private-fixture-secret'));
  await new Promise(r=>setTimeout(r,15));assert.equal(attempts,1);bad.setup.retry();await settled(bad.setup);assert.equal(attempts,2);
});
test('closing pending metadata preparation prevents a late launch',async t=>{
  let resolveInfo;const info=new Promise(r=>{resolveInfo=r;});const f=await fixture(t,{modelInfo:()=>info});await f.setup.configure(input);
  await new Promise(r=>setImmediate(r));const closed=f.setup.close();resolveInfo({context:{contextWindow:32768}});await closed;assert.equal(f.launches.length,0);
});
test('explicit stop cancels a pending startup, persists disabled intent and keeps the account data for reconfiguration',async t=>{
  let resolveInfo;const info=new Promise(r=>{resolveInfo=r;});const f=await fixture(t,{modelInfo:()=>info});await f.setup.configure(input);
  await new Promise(r=>setImmediate(r));await f.setup.stop();assert.equal(f.setup.snapshot().phase,'configured');assert.equal(f.launches.length,0);
  assert.equal(JSON.parse(await readFile(join(f.directory,'quick-setup.json'),'utf8')).config.enabled,false);
  f.setup.resume();assert.equal(f.setup.snapshot().phase,'configured');resolveInfo({context:{contextWindow:32768}});
});

test('profile can be saved without a model or connection; presets and offline CPU notebook defaults survive a display rename',async t=>{
  const f=await fixture(t,{selection:()=>undefined});
  await f.setup.save({...input,personaPreset:'naruto',name:'鸣人',initialMemory:'喜欢记下发现的矿点。'});
  assert.equal(f.launches.length,0);assert.equal(f.models.length,0);assert.equal(f.setup.snapshot().phase,'configured');
  let saved=JSON.parse(await readFile(join(f.directory,'quick-setup.json'),'utf8'));
  assert.equal(saved.config.enabled,false);assert.equal(saved.config.minecraft.memory.mode,'local-vector');assert.equal(saved.config.minecraft.perception.mineralVision,false);
  const owner=saved.config.minecraft.memoryAgentId;
  assert.match(await readFile(saved.config.personaFile,'utf8'),/漩涡鸣人/);assert.match(await readFile(saved.config.personaFile,'utf8'),/未经当前现场核验/);
  await f.setup.save({...input,name:'鸣人新名字'});saved=JSON.parse(await readFile(join(f.directory,'quick-setup.json'),'utf8'));
  assert.equal(saved.config.minecraft.memoryAgentId,owner);assert.equal(f.setup.snapshot().fields.personaPreset,'naruto');
  const restored=await createQuickSetup(f.options);t.after(()=>restored.close());restored.resume();
  assert.equal(restored.snapshot().fields.name,'鸣人新名字');assert.equal(restored.snapshot().fields.personality,f.setup.snapshot().fields.personality);assert.equal(f.launches.length,0);
});

test('explicit preferences reach the shared core and disabled viewer starts no viewer port',async t=>{
  const f=await fixture(t);await f.setup.configure({...input,mineralVision:true,viewerEnabled:false,listenPublicChat:false,serverSkins:false,toolProfile:'full'});await settled(f.setup);
  const c=f.launches[0];assert.equal(c.minecraft.perception.mineralVision,true);assert.equal(c.minecraft.viewerPort,0);assert.equal(c.tools.profile,'full');assert.equal(c.wake.publicChat,false);assert.equal(c.minecraft.remoteTextures,false);
  await f.setup.stop();await assert.rejects(f.setup.save({...input,mineralVision:'yes'}),/配置无效/);
  await assert.rejects(f.setup.save({...input,useLocalSkin:true}),/PNG/);
  await assert.rejects(f.setup.save({...input,skinPngBase64:'not png'}),/PNG/);
});

test('only declared usable DSH presets are admitted, and existing session capability bindings stay fixed',async t=>{
  const f=await fixture(t,{listPresets:async()=>[{id:'memory-tools',name:'记忆与搜索'},{id:'broken',broken:'private diagnostic'}]});
  assert.equal((await f.setup.describe()).dshPresets[1].broken,true);assert.ok(!JSON.stringify(await f.setup.describe()).includes('private diagnostic'));
  await assert.rejects(f.setup.save({...input,dshPreset:'missing'}),/预设当前不可用/);
  await f.setup.configure({...input,dshPreset:'memory-tools'});await settled(f.setup);const c=f.launches[0];assert.equal(c.dshPreset,'memory-tools');
  await f.setup.stop();await writeFile(join(c.dataDir,'session-id.txt'),'original-session');
  await assert.rejects(f.setup.save({...input,dshPreset:''}),/原会话已建立/);
  assert.equal(await readFile(join(c.dataDir,'session-id.txt'),'utf8'),'original-session');
  await f.setup.save({...input,dshPreset:'',newSession:true,goal:'Do not replay this stale goal'});
  const next=JSON.parse(await readFile(join(f.directory,'quick-setup.json'),'utf8'));
  assert.equal(next.config.dataDir,c.dataDir);assert.equal(next.config.minecraft.memoryAgentId,c.minecraft.memoryAgentId);
  assert.match(next.config.sessionKey,/^[a-f0-9-]{36}$/);assert.equal(next.config.goal,undefined);assert.equal(next.fields.goal,'');
  assert.equal(await readFile(join(c.dataDir,'session-id.txt'),'utf8'),'original-session');assert.equal(f.setup.snapshot().fields.hasSession,false);
});

test('explicit newSession rotates without changing a preset and preserves credentials, character, notebook and old conversation',async t=>{
  const f=await fixture(t);await f.setup.save({...input,goal:'自主生存',name:'测试角色',personality:'谨慎探索',loginPassword:'fixture-private-password'});
  const saved=JSON.parse(await readFile(join(f.directory,'quick-setup.json'),'utf8')),dir=saved.config.dataDir;
  await writeFile(join(dir,'session-id.txt'),'old-completed-conversation');
  await writeFile(join(dir,'notebook-fixture.json'),'immutable notebook evidence');
  const persona=await readFile(saved.config.personaFile,'utf8'),owner=saved.config.minecraft.memoryAgentId;
  await f.setup.save({...input,...f.setup.snapshot().fields,newSession:true});
  const next=JSON.parse(await readFile(join(f.directory,'quick-setup.json'),'utf8'));
  assert.match(next.config.sessionKey,/^[a-f0-9-]{36}$/);assert.equal(next.config.dataDir,dir);
  assert.equal(next.config.goal,'自主生存');assert.equal(next.config.minecraft.memoryAgentId,owner);
  assert.equal(next.config.minecraft.loginConfigFile,saved.config.minecraft.loginConfigFile);
  assert.equal(await readFile(saved.config.personaFile,'utf8'),persona);
  assert.equal(await readFile(join(dir,'notebook-fixture.json'),'utf8'),'immutable notebook evidence');
  assert.equal(await readFile(join(dir,'session-id.txt'),'utf8'),'old-completed-conversation');
  assert.equal(f.setup.snapshot().fields.hasSession,false);assert.equal(f.launches.length,0);assert.equal(f.models.length,0);
  const conversation=conversationDirectory(dir,next.config.sessionKey);await mkdir(conversation,{recursive:true});
  await writeFile(join(conversation,'session-id.txt'),'new-conversation');
  const restored=await createQuickSetup(f.options);t.after(()=>restored.close());assert.equal(restored.snapshot().fields.hasSession,true);
  await restored.configure({...input,...restored.snapshot().fields});await settled(restored);
  assert.equal(f.launches[0].sessionKey,next.config.sessionKey);assert.equal(f.launches[0].goal,'自主生存');
  await restored.stop();await restored.save({...input,...restored.snapshot().fields,newSession:true});
  const again=JSON.parse(await readFile(join(f.directory,'quick-setup.json'),'utf8'));
  assert.notEqual(again.config.sessionKey,next.config.sessionKey);
  assert.equal(await readFile(join(conversation,'session-id.txt'),'utf8'),'new-conversation');
});

test('newSession is honored before any session exists, while ordinary saves do not rotate it',async t=>{
  const f=await fixture(t);await f.setup.save({...input,newSession:true});
  const read=async()=>JSON.parse(await readFile(join(f.directory,'quick-setup.json'),'utf8')).config;
  const first=await read();assert.match(first.sessionKey,/^[a-f0-9-]{36}$/);
  await f.setup.save({...input,newSession:false});assert.equal((await read()).sessionKey,first.sessionKey);
  await f.setup.save({...input,newSession:true});assert.notEqual((await read()).sessionKey,first.sessionKey);
  assert.equal(f.launches.length,0);assert.equal(f.models.length,0);
  await assert.rejects(f.setup.save({...input,newSession:'true'}),/配置无效/);
});

test('switching worlds resumes each identity’s selected session, preset, and private notebook scope', async t => {
  const f = await fixture(t, { listPresets: async () => [{ id: 'alpha-tools' }, { id: 'beta-tools' }] });
  const saveFile = join(f.directory, 'quick-setup.json');
  const saved = async () => JSON.parse(await readFile(saveFile, 'utf8'));
  await f.setup.save({
    ...input, version: '1.21.11', name: 'Alpha', personality: 'alpha persona', dshPreset: 'alpha-tools',
    loginPassword: 'alpha-fixture-password',
  });
  const alphaDir = (await saved()).config.dataDir;
  await writeFile(join(alphaDir, 'session-id.txt'), 'alpha-original');
  await writeFile(join(alphaDir, 'notebook-fixture.json'), 'alpha notebook');
  await f.setup.save({ ...input, ...f.setup.snapshot().fields, newSession: true });
  const alpha = (await saved()).config;
  const alphaConversation = conversationDirectory(alphaDir, alpha.sessionKey);
  await mkdir(alphaConversation, { recursive: true });
  await writeFile(join(alphaConversation, 'session-id.txt'), 'alpha-current');

  // The only first-run state an older profile contains is its active config.
  await f.setup.close();
  const legacy = await saved();
  legacy.schema = 'dsh-mc-quick-setup/v1';
  legacy.config.minecraft.memoryAgentId = 'legacy-alpha-memory-id';
  await writeFile(saveFile, JSON.stringify(legacy));
  const upgraded = await createQuickSetup(f.options);
  t.after(() => upgraded.close());
  const betaFields = { ...input, address: 'beta.example.test:25565', dshPreset: 'beta-tools', name: 'Beta' };
  await upgraded.save(betaFields);
  const beta = (await saved()).config;
  assert.notEqual(beta.dataDir, alphaDir);
  assert.equal(beta.minecraft.loginConfigFile, undefined);
  assert.equal(upgraded.snapshot().fields.personality, '');
  await writeFile(join(beta.dataDir, 'session-id.txt'), 'beta-current');
  const alphaSelection = await readFile(join(alphaDir, 'session-selection.json'), 'utf8');
  assert.ok(!alphaSelection.includes('alpha-fixture-password'));

  await upgraded.close();
  const recovered = await createQuickSetup(f.options);
  t.after(() => recovered.close());
  const { address, username, auth } = input;
  await assert.rejects(recovered.configure({ address, username, auth, dshPreset: 'beta-tools' }), /原会话已建立/);
  await recovered.configure({ address, username, auth });
  await settled(recovered);
  const returned = f.launches.at(-1);
  assert.equal(returned.dataDir, alphaDir);
  assert.equal(returned.sessionKey, alpha.sessionKey);
  assert.equal(returned.name, 'Alpha');
  assert.equal(returned.minecraft.version, '1.21.11');
  assert.equal(returned.dshPreset, 'alpha-tools');
  assert.equal(returned.minecraft.memoryAgentId, 'legacy-alpha-memory-id');
  assert.equal(returned.minecraft.loginConfigFile, alpha.minecraft.loginConfigFile);
  assert.equal(recovered.snapshot().fields.personality, 'alpha persona');
  assert.equal(await readFile(join(alphaConversation, 'session-id.txt'), 'utf8'), 'alpha-current');
  assert.equal(await readFile(join(alphaDir, 'session-id.txt'), 'utf8'), 'alpha-original');
  assert.equal(await readFile(join(alphaDir, 'notebook-fixture.json'), 'utf8'), 'alpha notebook');

  await recovered.stop();
  await recovered.configure({ address: betaFields.address, username, auth });
  await settled(recovered);
  const again = f.launches.at(-1);
  assert.equal(again.dataDir, beta.dataDir);
  assert.equal(again.sessionKey, undefined);
  assert.equal(again.dshPreset, 'beta-tools');
  assert.equal(again.minecraft.loginConfigFile, undefined);
  assert.equal(await readFile(join(beta.dataDir, 'session-id.txt'), 'utf8'), 'beta-current');
});

test('an interrupted switch leaves the current selection authoritative and invalid saved pointers fail closed', async t => {
  const f = await fixture(t);
  const saveFile = join(f.directory, 'quick-setup.json');
  const saved = async () => JSON.parse(await readFile(saveFile, 'utf8')).config;
  const beta = { ...input, username: 'BetaAgent' };
  await f.setup.save(beta);
  const betaPersona = (await saved()).personaFile;
  await f.setup.save({ ...input, newSession: true });
  const alpha = await saved();
  const alphaConversation = conversationDirectory(alpha.dataDir, alpha.sessionKey);
  await mkdir(alphaConversation, { recursive: true });
  await writeFile(join(alphaConversation, 'session-id.txt'), 'alpha-current');
  const before = await readFile(saveFile, 'utf8');
  await rm(betaPersona);
  await mkdir(betaPersona);
  await assert.rejects(f.setup.save(beta), /配置未能保存/);
  assert.equal(await readFile(saveFile, 'utf8'), before);
  const pointer = join(alpha.dataDir, 'session-selection.json');
  const selection = JSON.parse(await readFile(pointer, 'utf8'));
  assert.equal(selection.sessionKey, alpha.sessionKey);

  await f.setup.close();
  const recovered = await createQuickSetup(f.options);
  t.after(() => recovered.close());
  assert.equal(recovered.snapshot().fields.hasSession, true);
  await recovered.configure(input);
  await settled(recovered);
  assert.equal(f.launches.at(-1).sessionKey, alpha.sessionKey);

  await recovered.stop();
  await rmdir(betaPersona);
  await recovered.save(beta);
  const betaConfig = await readFile(saveFile, 'utf8');
  const invalidSelections = [
    { ...selection, identity: 'another-identity' },
    { ...selection, sessionKey: '../escape' },
    { ...selection, version: undefined },
  ];
  for (const invalid of invalidSelections) {
    await writeFile(pointer, JSON.stringify(invalid));
    await assert.rejects(recovered.save(input), /会话指向无法读取/);
    assert.equal(await readFile(saveFile, 'utf8'), betaConfig);
    assert.equal(await readFile(join(alphaConversation, 'session-id.txt'), 'utf8'), 'alpha-current');
  }
});

test('external knowledge setup preserves an explicit index and its check does not start a model, game or session',async t=>{
  const calls=[],f=await fixture(t,{selection:()=>undefined,knowledge:async(config,args)=>{calls.push({config,args});return{status:'ready',index:{pages:22,chunks:570}};}});
  await f.setup.save({...input,minedojoIndexFile:join(f.directory,'references.sqlite'),minedojoRetrieval:'local-vector'});
  const result=await f.setup.knowledge({action:'help'});assert.equal(result.status,'ready');
  assert.deepEqual(calls[0].config.minecraft.knowledge,{minedojo:{indexFile:join(f.directory,'references.sqlite'),retrieval:'local-vector'}});
  assert.equal(f.launches.length,0);assert.equal(f.models.length,0);
  const next=await createQuickSetup(f.options);t.after(()=>next.close());
  assert.equal(next.snapshot().fields.minedojoIndexFile,join(f.directory,'references.sqlite'));
  await assert.rejects(f.setup.knowledge({action:'prepare'}));
  await assert.rejects(f.setup.save({...input,minedojoIndexFile:'relative.sqlite'}),/配置无效/);
  await f.setup.save({...input,minedojoIndexFile:''});
  const saved=JSON.parse(await readFile(join(f.directory,'quick-setup.json'),'utf8'));assert.equal(saved.config.minecraft.knowledge,undefined);
});

test('owner notebook port attributes user notes and performs no launch; arbitrary operations are rejected',async t=>{
  const received=[];const f=await fixture(t,{notebook:async(config,args)=>{received.push({config,args});return{saved:true};}});
  await f.setup.save(input);await f.setup.notebook({action:'remember',kind:'resource',summary:'矿点',content:'主世界 (1,2,3)，数量未知',dimension:'overworld',source:{kind:'runtime_observation'}});
  assert.equal(received[0].args.source.kind,'user_report');assert.equal(received[0].args.source.speaker,'owner');assert.match(received[0].args.source.reference,/^dsh-owner-notebook:/);
  assert.equal(f.launches.length,0);assert.equal(f.models.length,0);await assert.rejects(f.setup.notebook({action:'service'}));
});
test('setup Fetch API inherits native DSH owner authorization and only explicitly configured actions write/start',async t=>{
  const req=createRequire(resolve(process.env.DSH_RUNTIME??'.','package.json'));
  const{Context}=await import(pathToFileURL(req.resolve('@deepseek-ai/cordis')));
  const f=await fixture(t),root=new Context();
  const disposeConnection=await mountFixtureHostConnection(root,req.resolve);
  let fiber;const effects=[];
  attachQuickSetup({inject:(deps,fn)=>(fiber=root.inject(deps,fn)),effect(fn){effects.push(fn());}},f.setup);await fiber.await();
  const handler=root.get('connection').createSharedFetchHandler('/api'),owner={principal:{kind:'owner'}};
  const request=(action,config,revision)=>new Request('http://localhost/api/mc-harness/setup',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({type:'client-request',rpcId:'fixture-setup',method:'mc-harness/setup',payload:{action,config,revision}})});
  try{
    assert.equal((await handler.fetch(request('configure',input),{principal:{kind:'delegate'}})).status,403);assert.equal(f.launches.length,0);
    for(let i=0;i<3;i++)assert.equal((await(await handler.fetch(request('state'),owner)).json()).result.value.phase,'unconfigured');assert.equal(f.launches.length,0);
    assert.equal((await handler.fetch(request('execute'),owner)).status,400);
    const fromA=(await f.setup.save(input)).revision;
    assert.ok(fromA);
    const fromB=(await f.setup.save({...input,username:'AnotherAgent'})).revision;
    assert.notEqual(fromA,fromB);
    for(const action of ['connect','retry','configure','stop','save','notebook']){
      const result=(await(await handler.fetch(request(action,input,fromA),owner)).json()).result;
      assert.equal(result.error?.code,'setup-changed');
    }
    assert.equal(f.setup.snapshot().fields.username,'AnotherAgent');
    assert.equal(f.launches.length,0);
    assert.equal((await(await handler.fetch(request('configure',input),owner)).json()).result.ok,true);await settled(f.setup);assert.equal(f.launches.length,1);
    for(const close of effects)await close();assert.equal((await handler.fetch(request('state'),owner)).status,410);
    await fiber.dispose();assert.equal((await handler.fetch(request('state'),owner)).status,404);
  }finally{await f.setup.close();await fiber.dispose();await disposeConnection();}
});

test('reconfiguration serializes async teardown before restart, surfaces SESSION_IN_USE and sanitized errors, and wires system1 + updater', async t => {
  const order = [];
  let releaseDispose;
  let mode = 'slow-dispose';
  const f = await fixture(t, {
    listModels: async () => [{ provider: 'deepseek', providerLabel: 'DeepSeek', model: 'deepseek-flash', modelLabel: 'Flash' }],
    updater: {
      status: () => ({ currentVersion: '0.3.0-rc.33', updateAvailable: true, latest: { version: '0.3.0-rc.34' }, phase: 'idle', canAutoInstall: true }),
      async check() { return { currentVersion: '0.3.0-rc.33', updateAvailable: true, latest: { version: '0.3.0-rc.34' }, phase: 'idle', canAutoInstall: true }; },
      async install() { return { currentVersion: '0.3.0-rc.33', updateAvailable: false, installedVersion: '0.3.0-rc.34', phase: 'applied', canAutoInstall: true }; },
      async maybeAutoCheck() {},
    },
    launch: config => {
      order.push(`launch:${config.provider}/${config.model}:sys1=${config.system1?.mode}:${config.system1?.protocol ?? ''}`);
      if (mode === 'session-in-use') {
        return { ready: Promise.reject(Error('SESSION_IN_USE')), async dispose() { order.push('dispose:err'); } };
      }
      if (mode === 'plain-error') {
        return { ready: Promise.reject(Error('Paper Connection throttled')), async dispose() {} };
      }
      if (mode === 'slow-dispose') {
        return {
          ready: Promise.resolve(),
          async dispose() {
            order.push('dispose:start');
            await new Promise(resolve => { releaseDispose = resolve; });
            order.push('dispose:done');
          },
        };
      }
      return { ready: Promise.resolve(), async dispose() { order.push('dispose:fast'); } };
    },
  });
  t.after(() => { releaseDispose?.(); });

  const described = await f.setup.describe();
  assert.equal(described.dshModels.length, 1);
  assert.equal(described.fields, null);
  assert.equal(described.update.latest.version, '0.3.0-rc.34');

  await f.setup.configure({ ...input, mainModelProvider: 'deepseek', mainModelId: 'deepseek-reasoner' });
  await settled(f.setup);
  assert.equal(f.setup.snapshot().fields.system1Mode, 'off');
  assert.equal(f.setup.snapshot().fields.mainModelProvider, 'deepseek');
  assert.equal(f.setup.snapshot().fields.mainModelId, 'deepseek-reasoner');

  const stopping = f.setup.stop();
  for (let i = 0; i < 40 && !releaseDispose; i++) await new Promise(r => setTimeout(r, 5));
  releaseDispose();
  await stopping;
  await f.setup.configure({ ...input, mainModelProvider: '', mainModelId: '', system1Mode: 'custom', system1Protocol: 'native', system1Endpoint: 'http://127.0.0.1:8000/v1/systemone', system1Model: 'jev-latest', system1ApiKeyEnv: 'MC_DECIDER_KEY', system1TimeoutMs: 1200 });
  await settled(f.setup);
  const idxDisposeDone = order.indexOf('dispose:done');
  const idxSecondLaunch = order.indexOf('launch:existing-dsh/existing-model:sys1=custom:native');
  assert.ok(idxDisposeDone >= 0 && idxSecondLaunch > idxDisposeDone);

  releaseDispose = null;
  const stopping2 = f.setup.stop();
  for (let i = 0; i < 40 && !releaseDispose; i++) await new Promise(r => setTimeout(r, 5));
  releaseDispose?.();
  await stopping2;
  mode = 'session-in-use';
  await f.setup.configure(input);
  const busyState = await settled(f.setup);
  assert.equal(busyState.phase, 'failed');
  assert.match(busyState.error, /原会话正被 DSH 其他窗口占用/);

  mode = 'plain-error';
  f.setup.retry();
  const plainErrState = await settled(f.setup);
  assert.equal(plainErrState.phase, 'failed');
  assert.match(plainErrState.error, /Paper Connection throttled/);

  const upd = await f.setup.update({ op: 'install' });
  assert.equal(upd.update.phase, 'applied');
  assert.equal(upd.update.installedVersion, '0.3.0-rc.34');

  // Explicit per-character System 2 override works even when DSH global default selection is absent.
  const noDefault = await fixture(t, { selection: () => undefined });
  await noDefault.setup.configure({ ...input, mainModelProvider: 'custom-dsh', mainModelId: 'qwen-max' });
  await settled(noDefault.setup);
  assert.equal(noDefault.launches[0].provider, 'custom-dsh');
  assert.equal(noDefault.launches[0].model, 'qwen-max');
  assert.equal(noDefault.launches[0].system1.mode, 'off');
});

test('player scope and optional party reply survive restart but never travel inside a shared card',async t=>{
  const f=await fixture(t);
  const special={...input,address:'micro.kangqiang.site:25702'};
  const state=await f.setup.save({...special,companionAccounts:'Peer_1，Ally Peer_1',partyReplies:true,contextTokenLimit:'131072'});
  assert.equal(state.fields.companionAccounts,'Peer_1, Ally');
  assert.equal(state.fields.partyReplies,true);
  assert.ok(state.characters.every(c=>!('companionAccounts' in c)&&!('partyReplies' in c)));
  const ctrl=await createQuickSetup(f.options);t.after(()=>ctrl.close());
  ctrl.connect();await settled(ctrl);
  assert.deepEqual(f.launches.at(-1).autonomy,{mode:'continuous',companions:['Peer_1','Ally'],partyReplies:true});
  assert.equal(f.launches.at(-1).contextTokens,131072);await ctrl.stop();
  const changed={...state.fields,address:'unrelated.test:25565'};
  await ctrl.configure(changed);await settled(ctrl);
  assert.equal(f.launches.at(-1).serverPack,'none');
  assert.equal(f.launches.at(-1).autonomy.companions,undefined);
  assert.equal(f.launches.at(-1).autonomy.partyReplies,undefined);
  await ctrl.stop();await ctrl.configure(special);await settled(ctrl);
  assert.deepEqual(f.launches.at(-1).autonomy.companions,['Peer_1','Ally']);
  assert.equal(f.launches.at(-1).autonomy.partyReplies,true);await ctrl.stop();
  await ctrl.configure({...state.fields,characterId:'new',newSession:true});await settled(ctrl);
  assert.equal(f.launches.at(-1).autonomy.companions,undefined);
  assert.equal(f.launches.at(-1).autonomy.partyReplies,undefined);
});

test('empty, malformed, manual, or unrelated profiles cannot gain permission to answer a team',async t=>{
  const f=await fixture(t,{modelInfo:async()=>({context:{contextWindow:32768}})});
  for(const companionAccounts of ['@all','*','/tell','A','longer_than_game_user_name','friend,朋友']){
    await assert.rejects(f.setup.save({...input,companionAccounts,partyReplies:true}));
  }
  await assert.rejects(f.setup.save({...input,contextTokenLimit:80000}));
  for(const edit of [{companionAccounts:''},{companionAccounts:'Peer_2'},{companionAccounts:'Peer_2',goalMode:'manual',serverMode:'qiandengji'}]){
    await f.setup.configure({...input,partyReplies:true,contextTokenLimit:'131072',...edit});await settled(f.setup);
    const c=f.launches.at(-1);
    assert.equal(c.contextTokens,32768);
    assert.equal(c.autonomy.partyReplies,undefined);
    if(edit.goalMode==='manual')assert.equal(c.autonomy.companions,undefined);
    await f.setup.stop();
  }
});
