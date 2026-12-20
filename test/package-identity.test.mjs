import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { join } from 'node:path';

import { testBaseline, verifyInstalledPair } from '../scripts/test-sdk-pair.mjs';
const require = createRequire(import.meta.url);
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

test('npm name is scoped and resolves through package self-reference', () => {
  assert.equal(pkg.name, '@jcs130/dsh-minecraft-agent');
  assert.equal(require(`${pkg.name}/package.json`).version, pkg.version);
  assert.match(require.resolve(`${pkg.name}/lib/plugins/mc-harness.mjs`), /mc-harness\.mjs$/);
});

test('managed release metadata and the lockfile identify the shipped adapter version', () => {
  const lock = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8'));
  const sources = JSON.parse(readFileSync(new URL('../candidate-sources.json', import.meta.url), 'utf8'));
  assert.equal(lock.version, pkg.version);
  assert.equal(lock.packages[''].version, pkg.version);
  assert.equal(sources.adapterVersion, pkg.version);
});

test('browser bundle registers under the npm package name DSH loads it by', () => {
  const banner = readFileSync(new URL('../scripts/build-harness.mjs', import.meta.url), 'utf8');
  assert.ok(banner.includes(`id:${JSON.stringify(pkg.name)}`));
});

test('cordis patch rows point at the scoped module while row ids stay stable', () => {
  const patch = readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8');
  assert.match(patch, /id: mc-frontend\s+name: '@jcs130\/dsh-minecraft-agent'/);
  assert.match(patch, /id: mc-harness\s+name: '@jcs130\/dsh-minecraft-agent\/lib\/plugins\/mc-harness\.mjs'/);
});

test('only the two verified GitHub releases can be non-registry dependencies', async () => {
  const base=testBaseline();
  const archives=pkg.dshTestPair?await verifyInstalledPair():null;
  const read=name=>readFileSync(join(base,name),'utf8').replaceAll('\r\n','\n');
  const lock=JSON.parse(read('package-lock.json')),sources=JSON.parse(read('candidate-sources.json'));
  const release=JSON.parse(read('package.json'));
  const {MANAGED_CORE_VERSION,MANAGED_CORE_SOURCE_SHA256,CORE_URL,SERVER_PACK_URL,SERVER_PACK_VERSION,
    SERVER_PACK_SOURCE_SHA256}=await import(pathToFileURL(join(base,'src/managed-core.mjs')));
  for (const [path, entry] of Object.entries(lock.packages)) {
    if (!entry.resolved) continue;
    if (path === 'node_modules/agent-mc-world' || path === 'node_modules/agent-mc-qiandengji') {
      const name=path.split('/')[1], asset=sources.candidates.find(c=>c.role===(name==='agent-mc-world'?'core':'server-pack'));
      assert.equal(entry.resolved,asset.url);
      assert.equal(entry.resolved,release.dependencies[name]??release.optionalDependencies[name]);
      assert.equal(entry.resolved,lock.packages[''].dependencies[name]??lock.packages[''].optionalDependencies[name]);
      assert.equal(entry.version,asset.version);
      assert.equal(entry.integrity,asset.integrity);
      assert.match(entry.integrity,/^sha512-/);
      const installed=archives?archives[name==='agent-mc-world'?'core':'pack'].metadata:entry;
      assert.equal(require(name==='agent-mc-world'?'agent-mc-world/package.json':'../node_modules/agent-mc-qiandengji/package.json').version,installed.version);
      continue;
    }
    assert.ok(entry.resolved.startsWith('https://registry.npmjs.org/'), `${path}: ${entry.resolved}`);
  }
  const candidate=sources.candidates.find(c=>c.role==='core'),core=lock.packages['node_modules/agent-mc-world'];
  assert.equal(core.version,candidate.version);assert.equal(core.version,MANAGED_CORE_VERSION);
  assert.equal(candidate.sha256,MANAGED_CORE_SOURCE_SHA256);
  assert.equal(candidate.url,CORE_URL);
  assert.equal(CORE_URL,'https://github.com/jcs130/minecraft-ai-friend/releases/download/agent-mc-world-v'+core.version+'/agent-mc-world-'+core.version+'.tgz');
  const pack=sources.candidates.find(c=>c.role==='server-pack');
  assert.equal(pack.version,SERVER_PACK_VERSION);
  assert.equal(pack.sha256,SERVER_PACK_SOURCE_SHA256);
  assert.equal(pack.url,SERVER_PACK_URL);
  assert.match(pack.url,/^https:\/\/github\.com\/jcs130\/cortico-world-qiandengji\/releases\/download\/[\w.-]+\/agent-mc-qiandengji-[\w.-]+\.tgz$/);
  assert.ok(pack.url.endsWith('/agent-mc-qiandengji-'+pack.version+'.tgz'));
  assert.match(pack.sha256,/^[a-f0-9]{64}$/);
  assert.equal(read('src/managed-core.mjs'),read('lib/plugins/managed-core.mjs'));
  assert.equal(core.integrity,candidate.integrity);assert.match(candidate.commit,/^[a-f0-9]{40}$/);
  assert.match(candidate.sha256,/^[a-f0-9]{64}$/);
});
test('DSH metadata is localized and its icon is shipped through the public package',()=>{
  for(const language of ['en','zh']){
    const locale=require(`${pkg.name}/locale/${language}.json`);
    assert.ok(locale.meta.title);assert.ok(locale.meta.description);
  }
  assert.equal(pkg.dsh.client.platform,'web'); // Official Desktop consumes the shared Web client.
  assert.equal(pkg.dsh.manifestVersion,1);
  assert.ok(pkg.files.includes('assets/icon.svg'));
  assert.match(readFileSync(new URL('../assets/icon.svg',import.meta.url),'utf8'),/^<svg/);
});
test('optional audio setup is explicit and its help exits without downloading or starting a body',()=>{
  const output=spawnSync(process.execPath,[fileURLToPath(new URL('../bin/prepare-assets.mjs',import.meta.url)),'--help'],{encoding:'utf8',timeout:5000,windowsHide:true});
  assert.equal(output.status,0);assert.match(output.stdout,/Usage: dsh-minecraft-assets/);assert.equal(output.stderr,'');
});
