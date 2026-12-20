import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { validateSource, verifyCore, planRelease, proposeRelease as proposeFromDisk } from '../scripts/sync-core.mjs';
import { testBaseline } from '../scripts/test-sdk-pair.mjs';

const require = createRequire(import.meta.url);
// A development archive has no GitHub release URL. Exercise the projection
// against the original release inputs, and refuse any sync of the test tree.
const proposeRelease=require('../package.json').dshTestPair
  ? (...args)=>planRelease(...args,f=>readFileSync(join(testBaseline(),f),'utf8').replaceAll('\r\n','\n'))
  : proposeFromDisk;
const sources = require('../candidate-sources.json');
const current = sources.candidates.find(x => x.role === 'core');
const viewer = sources.viewer;
const bytes = Buffer.from('unit test for pin projections only');
const hash = createHash('sha256').update(bytes).digest('hex');
const integrity = 'sha512-'+createHash('sha512').update(bytes).digest('base64');
function fixture() {
  const version = current.version.replace(/\d+$/, n => String(Number(n)+1));
  const assetUrl = current.url.replaceAll(current.version,version);
  const source = {version,assetUrl,repository:current.repository,sourceDirectory:current.sourceDirectory,
    sourcePushed:true,channel:'github-prerelease',sourceCommit:'e'.repeat(40),sha256:hash,
    viewerIncluded:true,viewer:{mode:'bundled',sourceSHA256:viewer.sha256}};
  const metadata = structuredClone(require('agent-mc-world/package.json'));
  metadata.version = version;
  return {source, result:{metadata,integrity,viewer:{viewerCommit:viewer.commit}}};
}

test('rejects channels, mirrors, mutable versions, downgrades, missing Viewer and mismatched bytes', async()=>{
  const {source}=fixture();
  for (const change of [{assetUrl:source.assetUrl+'?redirect'}, {channel:'main'}, {repository:'https://github.com/alt/core'},
      {sourceCommit:'branch'}, {sourcePushed:false}, {version:'0.5.7-rc.160-preview.900.joint.1'},
      {version:'0.5.7-rc.160-preview.1'}, {version:'1.0.0'}, {viewerIncluded:false}, {viewer:{}},
      {version:current.version,assetUrl:current.url,sourceCommit:current.commit}])
    assert.throws(()=>validateSource({...source,...change},current));
  await assert.rejects(verifyCore(Buffer.from('tampered'),source),/SHA-256/);
  const same={...source,version:current.version,assetUrl:current.url,sha256:current.sha256,sourceCommit:current.commit};
  assert.equal(validateSource(same,current),current.artifactFile);
});

test('a compatible release updates managed and normal installs, both manifests and both digests together',()=>{
  const {source,result}=fixture();
  const original=readFileSync(new URL('../candidate-sources.json',import.meta.url));
  const p=proposeRelease(source,bytes,result);
  if(require('../package.json').dshTestPair)
    assert.throws(()=>proposeFromDisk(source,bytes,result),/Private SDK test trees/);
  const pkg=JSON.parse(p['package.json']), lock=JSON.parse(p['package-lock.json']).packages;
  const c=JSON.parse(p['candidate-sources.json']).candidates.find(x=>x.role==='core');
  assert.equal(pkg.dependencies['agent-mc-world'],source.assetUrl);
  assert.equal(lock[''].dependencies['agent-mc-world'],source.assetUrl);
  assert.equal(lock['node_modules/agent-mc-world'].integrity,integrity);
  assert.equal(lock['node_modules/agent-mc-world'].version,source.version);
  assert.equal(lock['node_modules/agent-mc-world'].resolved,source.assetUrl);
  assert.equal(c.version,source.version);
  assert.equal(c.sha256,hash);
  assert.equal(c.integrity,integrity);
  assert.equal(c.commit,source.sourceCommit);
  assert.equal(p['src/managed-core.mjs'],p['lib/plugins/managed-core.mjs']);
  for (const v of [hash,source.assetUrl,source.version]) assert.ok(p['src/managed-core.mjs'].includes(v));
  assert.deepEqual(readFileSync(new URL('../candidate-sources.json',import.meta.url)),original);
});

test('changed lock graph, executable mappings, lifecycle hooks and Viewer all require review',()=>{
  for(const edit of [r=>r.integrity='bad', r=>r.viewer.viewerCommit='f'.repeat(40),
      r=>r.metadata.dependencies.newModule='1.0.0',r=>r.metadata.bin={foo:'other.js'},
      r=>r.metadata.scripts={postinstall:'not executed'}]){
    const {source,result}=fixture();
    edit(result);
    assert.throws(()=>proposeRelease(source,bytes,result),/changed|review/i);
  }
});

import {mkdtemp,rm,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {checkProfile,emptyOutput,packedSdkGate,release} from '../scripts/release-verified.mjs'
test('a verified release requires a clean destination and two matching installed SDKs with the Viewer',async t=>{
 const out=await mkdtemp(join(tmpdir(),'dsh-release-gate-'))
 t.after(()=>rm(out,{recursive:true,force:true}))
 assert.equal(await emptyOutput(out),out)
 await writeFile(join(out,'keep'),'kept')
 await assert.rejects(emptyOutput(out),/empty output/)
 assert.equal(readFileSync(join(out,'keep'),'utf8'),'kept')
 await assert.rejects(release([out,'--apply']),/release:verified/)
 const expected={adapter:'1',core:'2',pack:'3'}
 const actual={adapterVersion:'1',coreVersion:'2',managedCoreVersion:'2',viewerIncluded:true,
   serverPackVersion:'3',sharedPhysicalCore:true,productionTsxDependency:false}
 assert.equal(checkProfile(actual,expected),actual)
 for(const field of Object.keys(actual))assert.throws(()=>checkProfile({...actual,[field]:undefined},expected))
})

test('verified releases replay the exact Viewer archive when the SDK exports autonomy',()=>{
 const source={version:'1.0.0',sha256:'a'.repeat(64)}
 const installed={name:'agent-mc-world',version:source.version,exports:{'./learning':'./learning.js'}}
 const tgz='example dir/candidate.tgz'
 assert.equal(packedSdkGate(installed,source,tgz),null)
 installed.exports['./autonomy']={import:'./api.js'}
 assert.deepEqual(packedSdkGate(installed,source,tgz),['scripts/test-packed-sdk.mjs','--tgz',tgz,
   '--version',source.version,'--sha256',source.sha256,'--require-viewer','--strict-world'])
 assert.throws(()=>packedSdkGate({...installed,version:'0.9.0'},source,tgz))
 assert.throws(()=>packedSdkGate({...installed,name:'other'},source,tgz))
})
