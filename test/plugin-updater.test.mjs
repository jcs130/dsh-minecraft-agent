import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { copyFile, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  compareSemver,
  selectReleaseUpdate,
  isAllowedGitHubAssetUrl,
  createPluginUpdater,
} from '../src/plugin-updater.mjs';

test('compareSemver orders stable and prerelease versions accurately', () => {
  assert.equal(compareSemver('0.3.0-rc.34', '0.3.0-rc.33'), 1);
  assert.equal(compareSemver('0.3.0-rc.9', '0.3.0-rc.10'), -1);
  assert.equal(compareSemver('0.3.0', '0.3.0-rc.34'), 1);
  assert.equal(compareSemver('v0.3.0-rc.33', '0.3.0-rc.33'), 0);
  assert.equal(compareSemver('0.3.1-rc.1', '0.3.0'), 1);
});

test('selectReleaseUpdate filters channels, drafts, and enforces GitHub HTTPS asset URLs', () => {
  const releases = [
    {
      tag_name: 'v0.3.0-rc.99',
      draft: true,
      prerelease: true,
      assets: [{ name: 'jcs130-dsh-minecraft-agent-0.3.0-rc.99.tgz', browser_download_url: 'https://github.com/jcs130/dsh-minecraft-agent/releases/download/v0.3.0-rc.99/jcs130-dsh-minecraft-agent-0.3.0-rc.99.tgz' }],
    },
    {
      tag_name: 'v0.3.0-rc.35',
      draft: false,
      prerelease: true,
      assets: [{ name: 'jcs130-dsh-minecraft-agent-0.3.0-rc.35.tgz', browser_download_url: 'http://github.com/insecure.tgz' }],
    },
    {
      tag_name: 'v0.3.0-rc.34',
      draft: false,
      prerelease: true,
      html_url: 'https://github.com/jcs130/dsh-minecraft-agent/releases/tag/v0.3.0-rc.34',
      body: 'Release notes rc.34',
      assets: [
        { name: 'jcs130-dsh-minecraft-agent-0.3.0-rc.34.tgz', browser_download_url: 'https://github.com/jcs130/dsh-minecraft-agent/releases/download/v0.3.0-rc.34/jcs130-dsh-minecraft-agent-0.3.0-rc.34.tgz' },
        { name: 'jcs130-dsh-minecraft-agent-0.3.0-rc.34.tgz.sha256', browser_download_url: 'https://github.com/jcs130/dsh-minecraft-agent/releases/download/v0.3.0-rc.34/jcs130-dsh-minecraft-agent-0.3.0-rc.34.tgz.sha256' },
      ],
    },
    {
      tag_name: 'v0.2.9',
      draft: false,
      prerelease: false,
      assets: [{ name: 'jcs130-dsh-minecraft-agent-0.2.9.tgz', browser_download_url: 'https://github.com/jcs130/dsh-minecraft-agent/releases/download/v0.2.9/jcs130-dsh-minecraft-agent-0.2.9.tgz' }],
    },
  ];
  assert.equal(isAllowedGitHubAssetUrl('https://objects.githubusercontent.com/file.tgz'), true);
  assert.equal(isAllowedGitHubAssetUrl('https://evil.example/file.tgz'), false);
  assert.equal(selectReleaseUpdate(releases, '0.3.0-rc.33', { channel: 'prerelease' })?.version, '0.3.0-rc.34');
  assert.equal(selectReleaseUpdate(releases, '0.3.0-rc.33', { channel: 'stable' }), null);
  assert.equal(selectReleaseUpdate(releases, '0.2.8', { channel: 'stable' })?.version, '0.2.9');
});

test('updater checks, verifies SHA-256, stops running body, installs via pluginManager, and rejects bad digests', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-mc-updater-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const tarballBytes = Buffer.from('fixture-tarball-contents-for-rc34');
  const validDigest = createHash('sha256').update(tarballBytes).digest('hex');
  let servedDigest = `${validDigest}  jcs130-dsh-minecraft-agent-0.3.0-rc.34.tgz\n`;

  const server = createServer((req, res) => {
    if (req.url === '/repos/jcs130/dsh-minecraft-agent/releases?per_page=15') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify([{
        tag_name: 'v0.3.0-rc.34',
        draft: false,
        prerelease: true,
        html_url: 'https://github.com/jcs130/dsh-minecraft-agent/releases/tag/v0.3.0-rc.34',
        body: 'Fixes startup and adds System 1',
        assets: [
          {
            name: 'jcs130-dsh-minecraft-agent-0.3.0-rc.34.tgz',
            browser_download_url: 'https://github.com/jcs130/dsh-minecraft-agent/releases/download/v0.3.0-rc.34/jcs130-dsh-minecraft-agent-0.3.0-rc.34.tgz',
          },
          {
            name: 'jcs130-dsh-minecraft-agent-0.3.0-rc.34.tgz.sha256',
            browser_download_url: 'https://github.com/jcs130/dsh-minecraft-agent/releases/download/v0.3.0-rc.34/jcs130-dsh-minecraft-agent-0.3.0-rc.34.tgz.sha256',
          },
        ],
      }]));
      return;
    }
    if (req.url === '/jcs130/dsh-minecraft-agent/releases/download/v0.3.0-rc.34/jcs130-dsh-minecraft-agent-0.3.0-rc.34.tgz') {
      res.writeHead(200, { 'content-type': 'application/octet-stream' });
      res.end(tarballBytes);
      return;
    }
    if (req.url === '/jcs130/dsh-minecraft-agent/releases/download/v0.3.0-rc.34/jcs130-dsh-minecraft-agent-0.3.0-rc.34.tgz.sha256') {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end(servedDigest);
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  t.after(() => { server.closeAllConnections?.(); return new Promise(resolve => server.close(resolve)); });

  const localFetch = (url, init) => {
    const u = new URL(String(url));
    return fetch(`http://127.0.0.1:${port}${u.pathname}${u.search}`, init);
  };

  // 1. Checksum mismatch fails closed, deletes .tmp, and never calls stopRunning or pluginManager.
  servedDigest = `${'0'.repeat(64)}  jcs130-dsh-minecraft-agent-0.3.0-rc.34.tgz\n`;
  let stops = 0, installs = 0;
  const badUpdater = createPluginUpdater({
    directory: join(dir, 'bad'),
    currentVersion: '0.3.0-rc.33',
    fetchImpl: localFetch,
    stopRunning: async () => { stops++; },
    pluginManager: { async installBundle() { installs++; return { application: 'applied' }; } },
  });
  const badRes = await badUpdater.install();
  assert.equal(badRes.phase, 'error');
  assert.match(badRes.error, /SHA-256/);
  assert.equal(stops, 0);
  assert.equal(installs, 0);
  const badFiles = await readdir(join(dir, 'bad', 'updates', '0.3.0-rc.34'));
  assert.deepEqual(badFiles, []);

  // 2. Valid digest verifies tarball, stops running body, and applies via pluginManager.
  servedDigest = `${validDigest}  jcs130-dsh-minecraft-agent-0.3.0-rc.34.tgz\n`;
  const callOrder = [];
  const goodUpdater = createPluginUpdater({
    directory: join(dir, 'good'),
    currentVersion: '0.3.0-rc.33',
    fetchImpl: localFetch,
    stopRunning: async () => { callOrder.push('stop'); },
    pluginManager: {
      async installBundle(spec, opts) {
        callOrder.push(`install:${opts.enabled}`);
        assert.equal(existsSync(spec), true);
        return { application: 'restart-required', restartReason: 'package-moved' };
      },
    },
  });
  const goodRes = await goodUpdater.install();
  assert.deepEqual(callOrder, ['stop', 'install:true']);
  assert.equal(goodRes.phase, 'restart-required');
  assert.equal(goodRes.installedVersion, '0.3.0-rc.34');
  assert.equal(goodRes.restartRequired, true);

  // 3. Missing pluginManager still verifies the local download and stays in this DSH profile.
  const manualUpdater = createPluginUpdater({
    directory: join(dir, 'manual'),
    currentVersion: '0.3.0-rc.33',
    fetchImpl: localFetch,
    stopRunning: async () => {},
  });
  const manualRes = await manualUpdater.install();
  assert.equal(manualRes.phase, 'manual-required');
  assert.equal(existsSync(manualRes.downloadedPath), true);
  assert.match(manualRes.manualCommand, /当前 DSH.*添加插件/);
  assert.doesNotMatch(manualRes.manualCommand, /npm install|--profile|https:/);

  // 4. maybeAutoCheck skips auto-install when busy or when autoInstallUpdates is false.
  let busyInstalls = 0;
  const autoUpdater = createPluginUpdater({
    directory: join(dir, 'auto'),
    currentVersion: '0.3.0-rc.33',
    fetchImpl: localFetch,
    pluginManager: { async installBundle() { busyInstalls++; return { application: 'applied' }; } },
  });
  const noAuto = await autoUpdater.maybeAutoCheck({ autoCheckUpdates: true, autoInstallUpdates: false, isBusy: () => false });
  assert.equal(noAuto.updateAvailable, true);
  assert.equal(busyInstalls, 0);
  await autoUpdater.maybeAutoCheck({ autoCheckUpdates: true, autoInstallUpdates: true, isBusy: () => true });
  assert.equal(busyInstalls, 0);
});

const bytes = Buffer.from('isolated DSH test archive');
const digest = 'sha256:' + createHash('sha256').update(bytes).digest('hex');
function release(version) {
  const name = `jcs130-dsh-minecraft-agent-${version}.tgz`;
  return { tag_name: 'v' + version, prerelease: false,
    assets: [{ name, digest, browser_download_url: 'https://github.com/test/' + name }] };
}
async function directory(t) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-check-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('channels isolate cached and concurrent checks, re-check the selected version and never trust a mismatched tag', async t => {
  const wrong = release('4.0.0');
  wrong.assets = release('0.1.0').assets;
  const rows = [wrong, release('3.0.0-rc.1'), release('2.0.0')];
  let downloads = 0;
  const updater = createPluginUpdater({ directory: await directory(t), currentVersion:'1.0.0',
    fetchImpl: async url => {
      if (url.endsWith('.tgz')) { downloads++; return new Response(bytes); }
      return Response.json(rows);
    },
  });
  const [preview, stable] = await Promise.all([updater.check(), updater.check({channel:'stable'})]);
  assert.equal(preview.latest.version, '3.0.0-rc.1');
  assert.equal(stable.latest.version, '2.0.0');
  assert.equal((await updater.check()).channel, 'prerelease');
  const changed = await updater.install({channel:'stable',version:preview.latest.version});
  assert.match(changed.error, /变更/);
  assert.equal(changed.latest.version, '2.0.0');
  assert.equal(downloads, 0);
  await assert.rejects(updater.check({channel:'invalid'}), /INVALID_PROFILE/);
});

test('pending restart belongs only to the originating profile and loaded version, including after errors', async t => {
  const dir = await directory(t), other = await directory(t);
  let installs = 0, fail = false;
  const opts = { directory:dir, currentVersion:'1.0.0',
    fetchImpl:async url => fail ? new Response(null,{status:503})
      : url.endsWith('.tgz') ? new Response(bytes) : Response.json([release('2.0.0')]),
    pluginManager:{ async installBundle(){ installs++; return { application:'restart-required',version:'2.0.0' }; } },
  };
  const result = await createPluginUpdater(opts).install();
  assert.equal(result.updateAvailable, false);
  assert.equal(result.installing, false);
  await copyFile(join(dir,'update-state.json'), join(other,'update-state.json'));
  assert.equal(createPluginUpdater({...opts,directory:other}).status().restartRequired, false);
  for (const currentVersion of ['0.9.0','2.0.0','3.0.0']) {
    assert.equal(createPluginUpdater({...opts,currentVersion}).status().restartRequired, false);
  }
  const updater = createPluginUpdater(opts);
  assert.equal(updater.status().phase, 'restart-required');
  fail = true;
  const checked = await updater.check({force:true});
  assert.match(checked.error, /503/);
  assert.equal(checked.phase, 'restart-required');
  fail = false;
  assert.equal((await updater.install()).restartRequired, true);
  assert.equal((await updater.check({force:true})).error, null);
  assert.equal(installs, 1);
});

test('missing checksum, failed teardown and wrong installed version fail closed, a valid retry works', async t => {
  const row=release('2.0.0');
  delete row.assets[0].digest;
  let installs=0, canStop=false;
  const updater=createPluginUpdater({directory:await directory(t),currentVersion:'1.0.0',
    fetchImpl:async url=>url.endsWith('.tgz')?new Response(bytes):Response.json([row]),
    stopRunning:async()=>{ if(!canStop)throw Error('teardown failed'); },
    pluginManager:{ async installBundle(){ return {application:'applied',version:++installs===1?'1.0.0':'2.0.0'}; } },
  });
  assert.match((await updater.install()).error,/SHA-256/);
  row.assets[0].digest=digest;
  assert.match((await updater.install()).error,/teardown failed/);
  assert.equal(installs,0);
  assert.match((await updater.install({isBusy:()=>true})).error,/先停止/);
  canStop=true;
  assert.match((await updater.install()).error,/不符/);
  assert.equal(updater.status().installedVersion,null);
  assert.equal((await updater.install()).phase,'applied');
  assert.equal((await updater.install()).updateAvailable,false);
  assert.equal(installs,2);
});


const baseRelease = 'https://github.com/jcs130/dsh-minecraft-agent/releases';
function satFeed({tag='v0.3.0-rc.99', status=403, budget='0', change=(kind,s)=>s}={}) {
  const trace=[];
  const name='jcs130-dsh-minecraft-agent-'+tag.slice(1)+'.tgz';
  const entry=t=>'<entry><id>tag:github.com,2008:Repository/1334990187/'+t+'</id>'+
    '<updated>2026-12-15T08:00:00Z</updated><link rel="alternate" href="'+baseRelease+'/tag/'+t+'"/>'+
    '<content type="html">&lt;id&gt;tag:github.com,2008:Repository/1334990187/v99.0.0-rc.9&lt;/id&gt;</content></entry>';
  const feed='<feed><id>tag:github.com,2008:'+baseRelease+'</id>'+entry('v0.3.0-rc.9')+entry(tag)+'</feed>';
  const row=file=>'<li><a href="/jcs130/dsh-minecraft-agent/releases/download/'+tag+'/'+file+'">file</a><span>'+digest+'</span></li>';
  return {trace,fetchImpl:async (url,options)=>{
    trace.push(url);
    if(url.startsWith('https://api.github.com/'))return new Response('',{status,headers:{'x-ratelimit-remaining':budget}});
    if(url===baseRelease+'.atom'||url===baseRelease+'/expanded_assets/'+tag){
      assert.equal(options.redirect,'error');
      const atom=url.endsWith('.atom');
      return new Response(change(atom?'feed':'assets',atom?feed:row(name)+row(name+'.sha256')),
        {headers:{'content-type':atom?'application/atom+xml; charset=utf-8':'text/html'}});
    }
    if(url===baseRelease+'/download/'+tag+'/'+name+'.sha256')return new Response(change('digest',digest.slice(7)+'  '+name));
    if(url===baseRelease+'/download/'+tag+'/'+name)return new Response(bytes);
    throw Error('Unexpected network origin');
  }};
}

test('a public RC update survives a real rate-limit response and still verifies both checksums',async t=>{
  for (const status of [403,429]){
    let installs=0;
    const src=satFeed({status});
    const api=createPluginUpdater({directory:await directory(t),currentVersion:'0.3.0-rc.38',fetchImpl:src.fetchImpl,
      pluginManager:{installBundle:async path=>{assert(existsSync(path));installs++;return {application:'restart-required',version:'0.3.0-rc.99'}}}});
    const check=await api.check();
    assert.equal(check.latest?.version,'0.3.0-rc.99');
    assert.equal(check.latest.sha256,digest.slice(7));
    assert.match(check.latest.notes,/限流/);
    assert.equal((await api.install({version:check.latest.version,isBusy:()=>true})).phase,'error');
    assert.equal(installs,0);
    assert.equal((await api.install({version:check.latest.version,isBusy:()=>false})).phase,'restart-required');
    assert.equal(installs,1);
    assert.equal(src.trace.filter(url=>url.endsWith('.atom')).length,2);
  }
})
test('ordinary permission errors, custom repos and stable checks never use RC discovery',async t=>{
  for (const opt of [{budget:'12'},{status:404},{channel:'stable'},{repo:'example/project'}]){
    const x=satFeed(opt);
    const api=createPluginUpdater({currentVersion:'0.2.0',directory:await directory(t),fetchImpl:x.fetchImpl,repo:opt.repo});
    const state=await api.check({channel:opt.channel});
    assert.equal(state.phase,'error');
    assert(!state.updateAvailable);
    assert.equal(x.trace.length,1);
  }
  const x=satFeed(), api=createPluginUpdater({currentVersion:'0.3.0-rc.99',directory:await directory(t),fetchImpl:x.fetchImpl});
  const state=await api.check();
  assert.equal(state.phase,'idle');
  assert(!state.updateAvailable);
  assert.equal(x.trace.length,2);
})
test('public discovery fails closed on malformed or unrelated metadata, mismatched rows or checksums',async t=>{
  for (const [where,mutate] of [
    ['feed',s=>s.replaceAll('Repository/1334990187/','Repository/123/')],
    ['feed',s=>s.replace('/tag/v0.3.0-rc.99','/tag/v1')],
    ['feed',s=>s.slice(0,-12)],['feed',s=>' '.repeat(1048576)+s],
    ['assets',s=>s.replace('/jcs130/','/fake/')],
    ['assets',s=>s+s],['assets',s=>s.replace('.tgz.sha256','.txt')],
    ['assets',s=>s.replace('<span>','<del>')],
    ['digest',()=> '0'.repeat(64)]
  ]){
    let installed=false;
    const x=satFeed({change:(kind,s)=>kind===where?mutate(s):s});
    const api=createPluginUpdater({currentVersion:'0.2.0',directory:await directory(t),fetchImpl:x.fetchImpl,
      pluginManager:{installBundle:async()=>{installed=true;return {application:'applied'}}}});
    const state=await api.install();
    assert.equal(state.phase,'error',where);
    assert(!installed);
    assert(!x.trace.some(url=>url.endsWith('.tgz')));
  }
})


test('transient API failures give a public RC its own timeout without bypassing access or integrity checks', async t => {
  for (const [reason, fallback] of [
    ['UND_ERR_CONNECT_TIMEOUT', true], ['ECONNRESET', true], [502, true], [503, true], [504, true],
    ['CERT_HAS_EXPIRED', false], ['ERR_TLS_CERT_ALTNAME_INVALID', false], ['opaque', false], [401, false], [200, false],
  ]) {
    const x = satFeed();
    let signal;
    const api = createPluginUpdater({directory:await directory(t),currentVersion:'0.3.0-rc.38',
      fetchImpl:async (url, options) => {
        if (url.startsWith('https://api.github.com/')) {
          signal = options.signal;
          if (typeof reason === 'number') return new Response('not valid JSON',{status:reason});
          throw new TypeError('fetch failed', {cause:{code:reason}});
        }
        assert.notEqual(options.signal, signal);
        return x.fetchImpl(url,options);
      }});
    const v = await api.check();
    assert.equal(v.updateAvailable, fallback);
    assert.equal(v.phase, fallback ? 'idle' : 'error');
    assert.equal(x.trace.length, fallback ? 2 : 0);
  }
});
