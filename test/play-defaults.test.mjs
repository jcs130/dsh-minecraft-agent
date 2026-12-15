import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
const base=resolve(process.env.MC_PLAY_PLUGIN??'.');
const require=createRequire(join(base,'package.json'));
const plugin=name=>import(pathToFileURL(join(base,process.env.MC_PLAY_PLUGIN?'lib/plugins':'src',name+'.mjs')));
const load=name=>import(pathToFileURL(require.resolve(name)));
const {selectPack,playConfig,objectives}=await plugin('play-defaults');
const {selectTools}=await plugin('harness-budget');
const {activateConfiguredGoal}=await plugin('harness-goal');
const {AutonomousContinuation}=await plugin('harness-autonomy');

test('explicit config and control inputs never acquire implicit standing authority',()=>{
  for(const config of [{},{autonomy:{mode:'continuous'}},{playStyle:'server',goal:'One trip'},
    {playStyle:'server',operatorRequest:{goal:'one'}},{playStyle:'server',goalControl:{action:'pause'}}]){
    assert.equal(playConfig(config),config);
  }
  assert.equal(selectPack('auto','micro.kangqiang.site.',25702),'qiandengji');
  assert.equal(selectPack('auto','micro.kangqiang.site',25565),'none');
  assert.throws(()=>playConfig({playStyle:'server',managedGoals:true}));
  const limited=playConfig({playStyle:'server',autonomy:{mode:'bounded'},tools:{profile:'lean'},minecraft:{autoReconnect:false}});
  assert.equal(limited.autonomousWake,false);assert.equal(limited.tools.profile,'lean');assert.equal(limited.minecraft.autoReconnect,false);
});
test('a server preset cannot claim or renew a foreign goal or reopen a settled session',async()=>{
  const cfg=playConfig({playStyle:'server'});
  const owner=new AutonomousContinuation({config:cfg});
  for(const phase of ['active','blocked','paused','complete']){
    const goal={id:'old',phase,activation:'disarmed',revision:1,objective:'Find a village'};
    assert.equal(await activateConfiguredGoal(cfg,{goals:{get:()=>goal}}),goal);
    owner.bind(goal);assert.equal(owner.owns(goal),false);
  }
});
for(const pack of ['none','qiandengji'])test('actual SDK and DSH goal service use one '+pack+' profile, no connection',async t=>{
  const special=pack==='qiandengji';
  if(special&&!process.env.MC_PLAY_PLUGIN){
    try{require.resolve('agent-mc-qiandengji');}catch{return t.skip('optional pack is not installed');}
  }
  const cfg=playConfig({playStyle:'server',serverPack:pack});
  const [{Context},{SessionStore},{SessionProjectionRegistry},{GoalService},core,mcp,{Client},{InMemoryTransport}]=await Promise.all([
    '@deepseek-ai/cordis','@deepseek-ai/dsh-session','@deepseek-ai/dsh-session-projection','@deepseek-ai/dsh-goal',
    'agent-mc-world/client','agent-mc-world/mcp','@modelcontextprotocol/sdk/client/index.js','@modelcontextprotocol/sdk/inMemory.js'
  ].map(load));
  const parent=new Context(),agents=new Map();
  const services=await parent.plugin({name:'game-session',apply(ctx){
    ctx.provide('agents',{get:id=>agents.get(id)});new SessionStore(ctx);new SessionProjectionRegistry(ctx);
  }}).await();
  const goalPlugin=await parent.plugin(GoalService).await();
  const fixture=await parent.plugin({name:'one-driver',inject:['sessions','goals'],async apply(ctx){
    const agent={id:'test',session:ctx.sessions.create('game')};agents.set(agent.id,agent);
    const api={goals:ctx.goals,agent,flush:async()=>{}};
    const goal=await activateConfiguredGoal(cfg,api);
    assert.equal(goal.activation,'armed');assert.equal(goal.objective,objectives[pack]);
    const life=new AutonomousContinuation({config:cfg});life.bind(goal);assert.ok(life.owns(goal));
    assert.equal((await activateConfiguredGoal(cfg,api)).id,goal.id);
    assert.equal(agent.session.log.filter(e=>e.type==='goal/change'&&e.data.operation==='create').length,1);
  }}).await();
  t.after(async()=>{await fixture.dispose();await goalPlugin.dispose();await services.dispose();await parent.fiber.dispose();});
  const dataDir=await mkdtemp(join(tmpdir(),'dsh-play-'));
  t.after(()=>rm(dataDir,{recursive:true,force:true}));
  const q=special?await load('agent-mc-qiandengji'):null;
  const Runtime=special?q.MymcAgentRuntime:core.MinecraftAgentClient;
  const runtime=new Runtime({dataDir,log:core.nullLogger(),cfg:{...structuredClone(special?q.MYMC_DEFAULTS:core.MINECRAFT_CLIENT_DEFAULTS),
    enabled:false,host:'offline.invalid',username:'Offline'}});
  const server=mcp.createMinecraftMcpServer(runtime,require('agent-mc-world/package.json').version,{turnOwnership:'host',catalog:'compact'});
  const [a,b]=InMemoryTransport.createLinkedPair(),client=new Client({name:'offline',version:'1'});
  try{
    await server.connect(a);await client.connect(b);
    const tools=selectTools((await client.listTools()).tools,cfg.tools).filter(t=>!t.name.endsWith('_practice'));
    const prefix=special?'mymc_':'mc_';
    assert.ok(tools.every(t=>t.name.startsWith(prefix)));
    const names=tools.map(t=>t.name.slice(prefix.length));
    for(const name of ['map','view_map','check','do','scout','chat','messages','combat_tactic','bag','blueprint','window','memory','stop'])assert.ok(names.includes(name),name);
    for(const name of ['cast','skills','task_action','guide'])assert.equal(names.includes(name),special,name);
    assert.ok(!names.includes('task'));
    t.diagnostic(pack+' active tools '+names.length);
  }finally{await client.close();await server.close();}
});
