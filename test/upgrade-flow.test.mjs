import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPluginUpdater } from '../src/plugin-updater.mjs';
import { createQuickSetup } from '../src/quick-setup.mjs';

const input = { address:'fixture.test:25565', username:'AgentOne', autoInstallUpdates:true };
const bytes = Buffer.from('offline DSH fixture');
const digest = 'sha256:' + createHash('sha256').update(bytes).digest('hex');
const releases = ['3.0.0-rc.1', '2.0.0'].map(version => {
  const name = `jcs130-dsh-minecraft-agent-${version}.tgz`;
  return { tag_name:'v'+version, prerelease:version.includes('-'),
    assets:[{ name, digest, browser_download_url:'https://github.com/fixture/'+name }] };
});

async function fixture(t, { onCheck, onInstall, ready, dispose } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'mc-upgrade-flow-'));
  const calls = { launches:0, installs:0, stops:0, downloads:0 };
  let setup;
  const updater = createPluginUpdater({ directory, currentVersion:'1.0.0',
    fetchImpl: async url => {
      if (url.endsWith('.tgz')) { calls.downloads++; return new Response(bytes); }
      await onCheck?.();
      return Response.json(releases);
    },
    stopRunning: () => { calls.stops++; return setup.stop(); },
    pluginManager: { async installBundle() {
      calls.installs++;
      return await onInstall?.() ?? { application:'restart-required' };
    } },
  });
  setup = await createQuickSetup({ directory, updater,
    parseAddress: () => ({host:'fixture.test',port:25565}),
    selection: () => ({provider:'test',model:'offline'}),
    modelInfo: async () => ({}), allocatePort:async()=>18080,
    launch: () => { calls.launches++; return { ready, dispose:async()=>dispose?.() }; },
  });
  t.after(async()=>{ await setup.close(); await rm(directory,{recursive:true,force:true}); });
  await setup.save({...input,viewerEnabled:false});
  return { setup, calls, updater };
}

test('setup can check during opening, play and shutdown, but cannot install until teardown settles', async t => {
  const ready = Promise.withResolvers(), stopped = Promise.withResolvers();
  const { setup, calls } = await fixture(t, {ready:ready.promise,dispose:()=>stopped.promise});
  assert.equal(setup.connect().phase,'opening');
  try {
    const check = await setup.update({op:'check',channel:'stable'});
    assert.equal(check.update.latest.version,'2.0.0');
    assert.equal(check.state.update.channel,'stable');
    await assert.rejects(setup.update({op:'install'}),/停止/);
    ready.resolve();
    for(let i=0;i<100 && setup.snapshot().phase==='opening';i++)await new Promise(r=>setTimeout(r,5));
    assert.equal(setup.snapshot().phase,'enabled');
    await setup.autoUpdateCheck();
    await assert.rejects(setup.update({op:'install'}),/停止/);
    const stopping = setup.stop();
    await assert.rejects(setup.update({op:'install'}),/停止/);
    assert.equal((await setup.update({op:'check'})).update.latest.version,'3.0.0-rc.1');
    assert.equal(calls.downloads,0);
    stopped.resolve();
    await stopping;
  } finally { ready.resolve(); stopped.resolve(); }
  const wrong = await setup.update({op:'install',channel:'stable',version:'3.0.0-rc.1'});
  assert.match(wrong.update.error,/变更/);
  assert.equal(calls.installs,0);
  const result = await setup.update({op:'install',channel:'stable',version:'2.0.0'});
  assert.equal(result.update.restartRequired,true);
  assert.equal(result.update.installedVersion,'2.0.0');
  assert.equal(calls.stops,0);
  assert.throws(()=>setup.connect(),/重启/);
  await assert.rejects(setup.configure(input),/重启/);
  assert.equal((await setup.save(input)).phase,'configured');
  assert.equal((await setup.update({op:'install'})).update.restartRequired,true);
  await setup.autoUpdateCheck();
  assert.equal(calls.installs,1);
});

for(const automatic of [false,true])test(`${automatic?'automatic':'manual'} install owns launch lock and releases it on failure`,async t=>{
  const started=Promise.withResolvers(), finish=Promise.withResolvers();
  const {setup,calls,updater}=await fixture(t,{onInstall:()=>{started.resolve();return finish.promise;}});
  const request=automatic?setup.autoUpdateCheck():setup.update({op:'install'});
  try {
    await Promise.race([started.promise,request.then(()=>assert.fail('installation did not reach the manager'))]);
    assert.equal(setup.snapshot().update.installing,true);
    assert.equal((await setup.update({op:'status'})).update.phase,'installing');
    assert.throws(()=>setup.connect(),/更新/);
    assert.throws(()=>setup.retry(),/更新/);
    await assert.rejects(setup.configure(input),/更新/);
    await assert.rejects(setup.stop(),/更新/);
    await assert.rejects(setup.update({op:'install'}),/更新/);
    await setup.autoUpdateCheck();
    assert.match((await updater.install({channel:'stable'})).error,/更新/);
    assert.equal(calls.installs,1);
    assert.equal(calls.launches,0);
    assert.equal(calls.stops,0);
  } finally { finish.resolve({application:'failed'}); }
  await request;
  assert.equal(setup.snapshot().update.installing,false);
  assert.equal(setup.snapshot().update.phase,'error');
  assert.equal(setup.connect().phase,'opening');
});

for(const change of ['channel','connection'])test(`auto check drops the installation after a ${change} change`,async t=>{
  const checked=Promise.withResolvers();
  const {setup,calls}=await fixture(t,{onCheck:()=>checked.promise});
  const pending=setup.autoUpdateCheck();
  if(change==='channel')await setup.save({...input,updateChannel:'stable'});
  else {
    assert.equal(setup.connect().phase,'opening');
    await setup.stop();
  }
  checked.resolve();
  await pending;
  assert.equal(calls.downloads,0);
  if(change==='channel'){
    assert.equal(setup.snapshot().update.channel,'stable');
    assert.equal(setup.snapshot().update.latest,null);
  }
});
