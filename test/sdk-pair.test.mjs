import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {test} from 'node:test';
import {create} from 'tar';
import {assertReleaseTree} from '../scripts/sync-core.mjs';
import {inspectArchive,projectPair,testBaseline} from '../scripts/test-sdk-pair.mjs';

const base=testBaseline();
const read=f=>JSON.parse(readFileSync(join(base,f),'utf8'));
const locked=read('package-lock.json');
function fixture(){
  const item=(name,version,letter)=>({
    metadata:{...structuredClone(locked.packages['node_modules/'+name]),name,version},
    sha256:letter.repeat(64),integrity:'sha512-'+Buffer.alloc(64,letter).toString('base64')
  });
  const pack=item('agent-mc-qiandengji',locked.packages['node_modules/agent-mc-qiandengji'].version,'b');
  pack.metadata.peerDependencies['agent-mc-world']='^0.5.7-rc.160-preview.357';
  return {core:item('agent-mc-world','0.5.7-rc.160-preview.360.joint.114.social.12','a'),pack};
}

test('pair projection pins both paths, including a server pack rebuilt at the same version',()=>{
  const pair=fixture(),out=projectPair(base,pair);
  const pkg=out['package.json'],lock=out['package-lock.json'];
  assert.equal(pkg.private,true);
  assert.throws(()=>assertReleaseTree(pkg),/Private SDK/);
  assert.throws(()=>assertReleaseTree({...pkg,private:false}),/Private SDK/);
  assert.equal(lock.version,pkg.version);
  assert.equal(lock.packages[''].version,pkg.version);
  assert.equal(out['src/managed-core.mjs'],out['lib/plugins/managed-core.mjs']);
  for(const [role,group] of [['core','dependencies'],['pack','optionalDependencies']]){
    const {sha256,integrity,metadata:{version,name}}=pair[role];
    const entry=lock.packages['node_modules/'+name];
    for(const source of [entry.resolved,pkg[group][name],lock.packages[''][group][name]])
      assert.equal(source,'file:'+role+'.tgz');
    assert.equal(entry.version,version);
    assert.equal(entry.integrity,integrity);
    assert.equal(pkg.dshTestPair[role],sha256);
    for(const value of [sha256,entry.resolved,version])assert.ok(out['src/managed-core.mjs'].includes(value));
  }
  assert.deepEqual(read('package-lock.json'),locked);
});

test('pair projection refuses unrelated graph changes, hidden install scripts and missing peers',()=>{
  for(const change of [p=>p.core.metadata.dependencies.added='1',p=>p.pack.metadata.peerDependencies.unrelated='1',
    p=>p.pack.metadata.scripts={postinstall:'unexpected'},p=>delete p.pack.metadata.peerDependencies['agent-mc-world']]){
    const pair=fixture();
    change(pair);
    assert.throws(()=>projectPair(base,pair),/review|missing pack peer/i);
  }
});

test('pair input fails closed for stale adapter versions, mixed pins and nonregistry dependencies',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'pair-lock-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  for(const f of ['package.json','candidate-sources.json'])await writeFile(join(dir,f),JSON.stringify(read(f)));
  for(const edit of [l=>l.version='0.0.0',l=>l.packages[''].version='0.0.0',
    l=>l.packages[''].dependencies['agent-mc-world']='file:unverified.tgz',
    l=>l.packages['node_modules/agent-mc-qiandengji'].integrity='bad',
    l=>l.packages['node_modules/other']={resolved:'file:unverified.tgz'}]){
    const lock=structuredClone(locked);
    edit(lock);
    await writeFile(join(dir,'package-lock.json'),JSON.stringify(lock));
    assert.throws(()=>projectPair(dir,fixture()),{code:'ERR_ASSERTION'});
  }
});

test('archive verification binds exact bytes and package identity before installation',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'pair-input-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'source.tgz');
  await mkdir(join(dir,'package'));
  const metadata={name:'agent-mc-world',version:'0.0.1'};
  await writeFile(join(dir,'package/package.json'),JSON.stringify(metadata));
  await create({file,cwd:dir,gzip:true},['package/package.json']);
  const sha256=createHash('sha256').update(readFileSync(file)).digest('hex');
  await assert.rejects(inspectArchive(file,metadata.name,'0'.repeat(64)),/SHA-256 mismatch/);
  await assert.rejects(inspectArchive(file,'agent-mc-qiandengji',sha256),{code:'ERR_ASSERTION'});
  const result=await inspectArchive(file,metadata.name,sha256);
  assert.deepEqual(result.metadata,metadata);
  assert.equal(result.integrity,'sha512-'+createHash('sha512').update(readFileSync(file)).digest('base64'));
});
