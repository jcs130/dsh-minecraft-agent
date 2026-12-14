import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname,resolve} from 'node:path';
import vm from 'node:vm';
import {createRequire} from 'node:module';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {connectionPreference,panelDescriptor,openHostConsole} from '../src/harness-panel.mjs';
import { mountFixtureHostConnection } from './fixtures/dsh-connection.mjs';

test('invitation status belongs to one DSH session and local snapshots do not query the website',async()=>{
  const routes=[];let inject,states=0,queries=0;
  const ctx={inject(_deps,cb){inject=cb;}};
  const panel=await openHostConsole(ctx,async()=>({url:'http://127.0.0.1:17851/',async close(){}}),'owner',{
    async state(){states++;return {state:'pending',gameReady:false};},
    async query(){queries++;return {state:'ready',gameReady:false};},
  });
  await inject({webServer:{port:17850},connection:{fetch:{register(route){routes.push(route);}}}});
  const access=routes.find(route=>route.path==='/api/mc-harness/access');assert.ok(access);
  const request=(sessionId,action)=>new Request('http://localhost/api/mc-harness/access',{method:'POST',body:JSON.stringify({type:'client-request',rpcId:'access-fixture',method:'mc-harness/access',payload:{sessionId,action}})});
  assert.equal((await(await access.fetch(request('other','query'))).json()).result.ok,false);
  assert.equal(states+queries,0);
  for(let i=0;i<3;i++)assert.equal((await(await access.fetch(request('owner','state'))).json()).result.value.access.state,'pending');
  assert.equal(states,3);assert.equal(queries,0);
  assert.equal((await(await access.fetch(request('owner','query'))).json()).result.value.access.gameReady,false);
  assert.equal(queries,1);assert.equal((await access.fetch(request('owner','register'))).status,400);
  await panel.close();
  assert.equal((await access.fetch(request('owner','query'))).status,410);assert.equal(queries,1);
});

test('operator pause survives restart and invalid persisted state cannot reconnect',()=>{
  const dir = mkdtempSync(join(tmpdir(),'dsh-panel-'));
  try {
    const file = join(dir,'connection.json'), pref = connectionPreference(file);
    assert.equal(pref.paused,false);pref.set(true);
    assert.equal(connectionPreference(file).paused,true);
    pref.set(false);assert.equal(connectionPreference(file,true).paused,false);
    writeFileSync(file,'{}');assert.throws(()=>connectionPreference(file));
  } finally {assert.equal(dirname(dir),resolve(tmpdir()));rmSync(dir,{recursive:true});}
});

test('a newly staged identity cannot inherit an older connect intent; explicit approval survives restart',()=>{
  const dir=mkdtempSync(join(tmpdir(),'dsh-panel-'));
  try {
    const file=join(dir,'connection.json'),binding='11111111-1111-4111-8111-111111111111',next='22222222-2222-4222-8222-222222222222';
    connectionPreference(file).set(false);
    assert.equal(connectionPreference(file,false,binding).paused,true);
    connectionPreference(file,false,binding).set(false);
    assert.equal(connectionPreference(file,true,binding).paused,false);
    assert.equal(connectionPreference(file,false,next).paused,true);
  } finally {assert.equal(dirname(dir),resolve(tmpdir()));rmSync(dir,{recursive:true});}
});
test('panel binding refuses unrelated sessions and contains no controls, credentials or prompts',()=>{
  assert.equal(panelDescriptor('owned','other','http://127.0.0.1:17851/').ok,false);
  assert.equal(panelDescriptor('owned','owned').ok,false);
  assert.deepEqual(panelDescriptor('owned','owned','http://127.0.0.1:17851/'),{ok:true,value:{sessionId:'owned',url:'http://127.0.0.1:17851/'}});
});
test('packaged native DSH browser half keeps a global page, sidebar entry and session view',()=>{
  let module;const entries=[];
  vm.runInNewContext(readFileSync(new URL('../lib/client.js',import.meta.url),'utf8'),{
    URL,window:{__ModuleLoader__:{load(value){module=value.factory(name=>name==='react/jsx-runtime'?{jsx:()=>null,jsxs:()=>null}:{});}}},
  });
  assert.deepEqual([...module.inject],['slots','connection','sessions']);
  module.apply({slots:{inject(_name,cb){cb();},register(options,view){entries.push({options,view});},registerFactory(options,view){entries.push({options,view,factory:true});}}});
  const tab=entries.find(entry=>entry.options.name==='conversation.view');
  assert.equal(tab.options.id,'mc-panel');assert.equal(typeof tab.view,'function');
  const main=entries.find(entry=>entry.options.name==='main');assert.equal(main.options.key,'minecraft');
  const navigation=entries.find(entry=>entry.options.name==='sidebar.panellist');
  assert.equal(navigation.options.id,main.options.key);assert.equal(navigation.options.label(),'Minecraft');
  assert.equal(typeof main.view,'function');assert.equal(typeof navigation.view,'function');
  assert.equal(tab.options.children,undefined);assert.equal(main.options.children['minecraft.panel'].scope,'session');
  const decision=entries.find(entry=>entry.options.name==='minecraft.decision');assert.ok(decision);
  let rendered;
  decision.view({useSession:select=>select({openState:'open',running:false}),useProjection:()=>({goal:{objective:'Find a safe home',phase:'active'}}),
    renderFactorySlot:(name,owner,options)=>{rendered={name,owner,options};return null;}});
  assert.equal(rendered.name,'conversation.content');assert.equal(rendered.owner.variant,'embedded');
  rendered.options.slots.views({renderSlot:(name,owner)=>{assert.equal(name,'conversation.session');assert.equal(owner.view,'chat');return null;}});
  assert.equal(module.localPanelUrl('http://127.0.0.1:17851/'),'http://127.0.0.1:17851/');
  for(const url of ['https://remote.test/','javascript:alert(1)','http://user:pass@127.0.0.1:17851/','http://127.0.0.1:17851/?token=secret']) assert.equal(module.localPanelUrl(url),null);
  const pkg=JSON.parse(readFileSync(new URL('../package.json',import.meta.url)));
  assert.equal(pkg.exports['./client'],'./lib/client.js');assert.ok(pkg.files.includes('lib/client.js'));
});

test('global discovery returns only the owned panel metadata and rejects malformed envelopes',async()=>{
  let ready,status;const routes=[];
  const panel=await openHostConsole({inject(_deps,fn){ready=fn;}},async()=>({url:'http://127.0.0.1:17851/',async close(){}}),'owned',undefined,()=>status);
  await ready({webServer:{port:17850},connection:{fetch:{register(route){routes.push(route);}}}});
  const discovery=routes.find(route=>route.path==='/api/mc-harness/panel-info');assert.ok(discovery);
  assert.deepEqual(discovery.methods,['POST']);
  const request=(method='mc-harness/panel-info',payload={})=>new Request('http://localhost/api/mc-harness/panel-info',{
    method:'POST',body:JSON.stringify({type:'client-request',rpcId:'discovery-fixture',method,payload})});
  const response=await discovery.fetch(request());assert.equal(response.headers.get('cache-control'),'no-store');
  assert.deepEqual((await response.json()).result,{ok:true,value:{sessionId:'owned',url:'http://127.0.0.1:17851/'}});
  for(const [snapshot,connection] of [[{ready:false},'waiting'],[{ready:true},'ready'],[{ready:true,paused:true},'paused'],[{},'unknown']]){
    status={...snapshot,username:'not public',location:'not public'};
    const {result}=await (await discovery.fetch(request(undefined,{includeConnection:true}))).json();
    assert.deepEqual(result,{ok:true,value:{sessionId:'owned',url:'http://127.0.0.1:17851/',connection}});
  }
  assert.equal((await discovery.fetch(request('connect'))).status,400);
  assert.equal((await discovery.fetch(new Request('http://localhost/api/mc-harness/panel-info',{method:'POST',body:'invalid'}))).status,400);
  await panel.close();assert.equal((await discovery.fetch(request())).status,410);
});

test('the original session tab keeps the native outer composer and never recursively embeds conversation.content',()=>{
  for(const globalEntry of [false,true]){
    const values=[{sessionId:'owned',url:'http://127.0.0.1:17851/'},undefined,false],entries=[],factories=[];
    const jsx=(type,props)=>({type,props});let entry;
    vm.runInNewContext(readFileSync(new URL('../lib/client.js',import.meta.url),'utf8'),{
      URL,window:{__ModuleLoader__:{load(value){entry=value.factory(name=>name==='react'?{useEffect(){},useState:()=>[values.shift(),()=>{}]}:{jsx,jsxs:jsx});}}},
    });
    entry.apply({sessions:{},slots:{inject(_name,cb){cb();},register(options,view){entries.push({options,view});},registerFactory(){}}});
    const panel=entries.find(e=>e.options.name==='conversation.view').view;
    const tree=panel({sessionId:'owned',embeddedComposer:globalEntry,renderFactorySlot(name){factories.push(name);return null;}});
    assert.ok(tree);assert.deepEqual(factories,globalEntry?['minecraft.decision']:[]);
  }
});

test('native SlotCore accepts both Minecraft entry points without reclaiming any upstream slot',async()=>{
  const req=createRequire(new URL('../package.json',import.meta.url));
  const {SlotCore}=await import(pathToFileURL(req.resolve('@deepseek-ai/dsh-client-ui-slots')));
  const core=new SlotCore();const empty=()=>null;
  core.register({name:'root',children:{main:{kind:'keyed',scope:'root'},'sidebar.panellist':{kind:'list',scope:'root'},'conversation.session':{kind:'single',scope:'session'}}},empty);
  core.register({name:'conversation.session',children:{'conversation.view':{kind:'list',scope:'session'}}},empty);
  let entry;vm.runInNewContext(readFileSync(new URL('../lib/client.js',import.meta.url),'utf8'),{
    URL,window:{__ModuleLoader__:{load(value){entry=value.factory(()=>({}));}}},
  });
  entry.apply({sessions:{},slots:{inject(_name,fn){fn();},register:core.register.bind(core),registerFactory:core.registerFactory.bind(core)}});
  assert.equal(core.specDynamic('minecraft.panel').scope,'session');assert.ok(core.factory('minecraft.decision'));
  assert.ok(core.entriesOfSlot('conversation.view').some(value=>value.options.id==='mc-panel'));
});

test('global Minecraft viewer retains only the supplied existing session and releases once after unmount',async()=>{
  let entry;vm.runInNewContext(readFileSync(new URL('../lib/client.js',import.meta.url),'utf8'),{
    URL,AbortController,window:{__ModuleLoader__:{load(value){entry=value.factory(()=>({}));}}},
  });
  let release=0,resolveReady,shown=0;const ready=new Promise(resolve=>{resolveReady=resolve;});let signal;
  const stop=entry.retainPanelSession({retain(id,options){assert.equal(id,'owned-session');assert.equal(options.source,'minecraftPanel');signal=options.signal;return{ready,release(){release++;}};}},'owned-session',()=>{shown++;});
  stop();stop();resolveReady();await new Promise(resolve=>setImmediate(resolve));assert.equal(release,1);assert.equal(shown,0);assert.equal(signal.aborted,true);
});

test('failed native session preparation releases its retained reference before asking the user to retry',async()=>{
  let entry;vm.runInNewContext(readFileSync(new URL('../lib/client.js',import.meta.url),'utf8'),{
    URL,AbortController,window:{__ModuleLoader__:{load(value){entry=value.factory(()=>({}));}}},
  });
  let release=0,reported=0;
  const stop=entry.retainPanelSession({retain(){return{ready:Promise.reject(Error('private host error')),release(){release++;}};}},'owned-session',(value,error)=>{
    assert.equal(value,undefined);assert.ok(error&&!error.includes('private'));reported++;
  });
  await new Promise(resolve=>setImmediate(resolve));assert.equal(release,1);assert.equal(reported,1);stop();assert.equal(release,1);
});

test('global discovery distinguishes a disabled console without creating a body',async()=>{
  let ready;const routes=[];
  const panel=await openHostConsole({inject(_deps,fn){ready=fn;}},undefined,'owned');
  await ready({webServer:{port:17850},connection:{fetch:{register(route){routes.push(route);}}}});
  const discovery=routes.find(route=>route.path==='/api/mc-harness/panel-info');
  const result=await(await discovery.fetch(new Request('http://localhost/api/mc-harness/panel-info',{method:'POST',body:JSON.stringify({
    type:'client-request',rpcId:'disabled-fixture',method:'mc-harness/panel-info',payload:{}})}))).json();
  assert.equal(result.result.ok,false);assert.equal(result.result.error.code,'unavailable');
  await panel.close();
});
test('late DSH Web service binds the real port and authenticates the matching panel channel',async()=>{
  let ready,channel,handler,closed=0;const created=[];
  const ctx={inject(deps,fn){assert.deepEqual(deps,['connection','webServer']);ready=fn;}};
  const panel=await openHostConsole(ctx,async origins=>{created.push([...origins]);return{url:'http://127.0.0.1:17851/',close:async()=>{closed++;}};},'owned');
  assert.deepEqual(created,[[]]);assert.equal(panel.url,'http://127.0.0.1:17851/');
  await ready({webServer:{port:17850},connection:{fetch:{register(route){channel=route.path;handler=route.fetch;}}}});
  assert.deepEqual(created,[[],['http://127.0.0.1:17850','dsh-app://app']]);assert.equal(closed,1);assert.equal(channel,'/api/mc-harness/panel');
  const request=id=>new Request('http://localhost/api/mc-harness/panel',{method:'POST',body:JSON.stringify({type:'client-request',rpcId:'fixture-rpc',method:'mc-harness/panel',payload:{sessionId:id}})});
  assert.equal((await(await handler(request('owned'))).json()).result.ok,true);
  assert.equal((await(await handler(request('other'))).json()).result.ok,false);
  await panel.close();await panel.close();assert.equal(closed,2);assert.equal(panel.url,undefined);
});
test('headless console closes normally and a disposed host cannot reopen it on a late service',async()=>{
  let ready,count=0,closed=0,registered=0;
  const panel=await openHostConsole({inject(_deps,fn){ready=fn;}},async()=>{count++;return{url:'http://127.0.0.1:17851/',close:async()=>{closed++;}};},'owned');
  await panel.close();await ready({webServer:{port:17850},connection:{fetch:{register(){registered++;}}}});
  assert.equal(count,1);assert.equal(closed,1);assert.equal(registered,0);
});
test('native separated service providers register and dispose the authenticated exact route',async()=>{
  const req=createRequire(resolve(process.env.DSH_RUNTIME??'.','package.json'));
  const {Context}=await import(pathToFileURL(req.resolve('@deepseek-ai/cordis')));
  const root=new Context();
  const disposeConnection=await mountFixtureHostConnection(root,req.resolve);
  let fiber;const panel=await openHostConsole({inject:(deps,fn)=>(fiber=root.inject(deps,fn))},async()=>({url:'http://127.0.0.1:17851/',close:async()=>{}}),'owned');
  try{
    await fiber.await();
    const handler=root.get('connection').createSharedFetchHandler('/api');
    const make=()=>new Request('http://localhost/api/mc-harness/panel',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({type:'client-request',rpcId:'native-rpc',method:'mc-harness/panel',payload:{sessionId:'owned'}})});
    const owner={principal:{kind:'owner'}};
    assert.equal((await(await handler.fetch(make(),owner)).json()).result.value.sessionId,'owned');
    const discover=()=>new Request('http://localhost/api/mc-harness/panel-info',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({type:'client-request',rpcId:'native-discovery',method:'mc-harness/panel-info',payload:{}})});
    assert.equal((await(await handler.fetch(discover(),owner)).json()).result.value.sessionId,'owned');
    for(const request of [make(),discover()]) assert.equal((await handler.fetch(request,{principal:{kind:'delegate'}})).status,403);
    await panel.close();await fiber.dispose();
    assert.equal((await handler.fetch(make(),owner)).status,404);
    assert.equal((await handler.fetch(discover(),owner)).status,404);
  }finally{await panel.close();await fiber.dispose();await disposeConnection();}
});
test('native DSH metadata reader resolves the localized package and its shipped icon',async()=>{
  const req=createRequire(resolve(process.env.DSH_RUNTIME??'.','package.json'));
  const {readPluginMeta}=await import(pathToFileURL(req.resolve('@deepseek-ai/dsh-app-boot')));
  const meta=readPluginMeta('@jcs130/dsh-minecraft-agent',new URL('../package.json',import.meta.url).href);
  assert.equal(meta.error,undefined);assert.equal(meta.title.en,'Minecraft Agent');assert.equal(meta.title.zh,'我的世界 Agent');
  assert.ok(meta.icon.startsWith('data:image/svg+xml;base64,'));
});
test('native DSH patch composition keeps one configured body and a passive frontend entry',async()=>{
  const req=createRequire(resolve(process.env.DSH_RUNTIME??'.','package.json'));
  const {loadOverlayPatches}=await import(pathToFileURL(req.resolve('@deepseek-ai/dsh-app-boot')));
  const {applyEntryPatches}=await import(pathToFileURL(req.resolve('@deepseek-ai/cordis-plugin-include')));
  const patches=loadOverlayPatches('offline',fileURLToPath(new URL('../cordis.patch.yml',import.meta.url)));
  const warnings=[];
  const entries=result=>Array.isArray(result)?result:result.data;
  const installed=entries(applyEntryPatches([],patches,(...args)=>warnings.push(args)));
  assert.equal(installed.filter(row=>row.config?.configFile).length,0);
  const configured=entries(applyEntryPatches([],[...patches,{id:'mc-harness',config:{configFile:'offline-agent.json'}}],(...args)=>warnings.push(args)));
  const bodies=configured.filter(row=>row.config?.configFile);
  assert.equal(bodies.length,1);assert.equal(bodies[0].name,'@jcs130/dsh-minecraft-agent/lib/plugins/mc-harness.mjs');
  assert.equal(configured.find(row=>row.id==='mc-frontend').config.configFile,'');
  assert.equal(configured.find(row=>row.id==='mc-frontend').name,'@jcs130/dsh-minecraft-agent');
  assert.deepEqual(warnings,[]);
});
test('openHostConsole cleanly unregisters Fetch routes on close so stop and restart never collide', async () => {
  const req = createRequire(resolve(process.env.DSH_RUNTIME ?? '.', 'package.json'));
  const { Context } = await import(pathToFileURL(req.resolve('@deepseek-ai/cordis')));
  const root = new Context();
  const disposeConnection = await mountFixtureHostConnection(root, req.resolve);
  const owner = { principal: { kind: 'owner' } };
  const handler = root.get('connection').createSharedFetchHandler('/api');
  const discover = () => new Request('http://localhost/api/mc-harness/panel-info', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'client-request', rpcId: 'lifecycle-check', method: 'mc-harness/panel-info', payload: {} }),
  });
  try {
    for (const [sess, port] of [['sess-1', 17911], ['sess-2', 17912]]) {
      let panel;
      const child = root.plugin({
        name: `child-${sess}`,
        apply: async scoped => {
          scoped.effect(() => async () => { await panel?.close(); });
          panel = await openHostConsole(scoped, async () => ({ url: `http://127.0.0.1:${port}/`, close: async () => {} }), sess);
        },
      });
      await child.await();
      await new Promise(r => setTimeout(r, 30));
      const res = await (await handler.fetch(discover(), owner)).json();
      assert.equal(res.result.value.sessionId, sess);
      assert.equal(res.result.value.url, `http://127.0.0.1:${port}/`);
      await child.dispose();
      assert.equal((await handler.fetch(discover(), owner)).status, 404);
    }
  } finally {
    await disposeConnection();
  }
});
