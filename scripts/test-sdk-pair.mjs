/** Private, disposable compatibility test for two independently pinned archives.
 * Never infer the provenance of a development build from its version string. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {copyFileSync,readFileSync,realpathSync,writeFileSync} from 'node:fs';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';
import {list} from 'tar';
import {assertReleaseTree,checkGraph,constants} from './sync-core.mjs';
import {copySources} from './release-verified.mjs';
import {assertCoreIncludesViewer} from '../src/managed-core.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
const text=(dir,f)=>readFileSync(join(dir,f),'utf8').replaceAll('\r\n','\n');
const json=(dir,f)=>JSON.parse(text(dir,f));
const specs=[
  ['core','agent-mc-world','dependencies','MANAGED_CORE','CORE_URL'],
  ['pack','agent-mc-qiandengji','optionalDependencies','SERVER_PACK','SERVER_PACK_URL']
];
const sourceFile='src/managed-core.mjs', builtFile='lib/plugins/managed-core.mjs';
const baselineFiles=['package.json','package-lock.json','candidate-sources.json',sourceFile,builtFile,'src/dsh-native-streams.mjs'];
const digest=(bytes,kind='sha256',enc='hex')=>createHash(kind).update(bytes).digest(enc);

export async function inspectArchive(file,name,expected){
  const bytes=readFileSync(file);
  if(!/^[a-f0-9]{64}$/.test(expected)||digest(bytes)!==expected)throw Error(name+' SHA-256 mismatch');
  const seen=new Set();
  let metadata;
  await list({file,strict:true,onEntry:async entry=>{
    const path=entry.path;
    if(!path.startsWith('package/')||path.includes('\\')||path.split('/').includes('..')||
       !['File','Directory'].includes(entry.type)||seen.has(path))throw Error('Unexpected archive member in '+name);
    seen.add(path);
    if(path==='package/package.json')metadata=JSON.parse(Buffer.from(await entry.bytes()).toString('utf8'));
  }});
  assert.ok(metadata,'Missing package/package.json');
  assert.equal(metadata.name,name);
  assert.match(metadata.version,/^\d+\.\d+\.\d+(?:-[0-9a-z.-]+)?$/i);
  return {metadata,sha256:expected,integrity:'sha512-'+digest(bytes,'sha512','base64')};
}

export function projectPair(base,archives){
  const pkg=json(base,'package.json'),lock=json(base,'package-lock.json'),sources=json(base,'candidate-sources.json');
  assertReleaseTree(pkg);
  assert.equal(lock.version,pkg.version);
  assert.equal(lock.packages[''].version,pkg.version);
  assert.equal(sources.adapterVersion,pkg.version);
  const marker={};
  const pins={};
  for(const [role,name,group,prefix,urlKey] of specs){
    const {metadata,sha256,integrity}=archives[role];
    const entry=lock.packages['node_modules/'+name];
    const release=sources.candidates.find(c=>c.role===(role==='core'?'core':'server-pack'));
    assert.equal(entry.version,release.version);
    assert.equal(entry.integrity,release.integrity);
    for(const url of [entry.resolved,pkg[group][name],lock.packages[''][group][name]])assert.equal(url,release.url);
    assert.equal(metadata.name,name);
    // Only this peer may move together with the core. npm checks its range and
    // we check that the pack loads the same physical SDK after installation.
    if(role==='pack'){
      const peer=metadata.peerDependencies?.['agent-mc-world'];
      assert.ok(typeof peer==='string'&&peer.length>0,'Missing pack peer');
      entry.peerDependencies['agent-mc-world']=peer;
    }
    checkGraph(metadata,entry);
    const url='file:'+role+'.tgz';
    marker[role]=sha256;
    pkg[group][name]=lock.packages[''][group][name]=url;
    Object.assign(entry,{version:metadata.version,resolved:url,integrity});
    Object.assign(pins,{[prefix+'_VERSION']:metadata.version,[prefix+'_SOURCE_SHA256']:sha256,[urlKey]:url});
  }
  for(const [path,v] of Object.entries(lock.packages)){
    if(v.resolved&&!specs.some(([,name])=>path==='node_modules/'+name))
      assert.ok(v.resolved.startsWith('https://registry.npmjs.org/'),'Unexpected dependency '+path);
  }
  pkg.private=true;
  pkg.dshTestPair=marker;
  const managed=constants(text(base,sourceFile),pins);
  return {'package.json':pkg,'package-lock.json':lock,[sourceFile]:managed,[builtFile]:managed};
}

export function testBaseline(dir=root){
  const pkg=json(dir,'package.json');
  if(!pkg.private&&!Object.hasOwn(pkg,'dshTestPair'))return dir;
  assert.ok(pkg.private===true&&pkg.dshTestPair,'Incomplete private SDK test profile');
  return join(dir,'release-baseline');
}

async function readPair(dir,hashes){
  const result={};
  for(const [role,name] of specs)result[role]=await inspectArchive(join(dir,role+'.tgz'),name,hashes[role]);
  return result;
}
export async function verifyInstalledPair(dir=root){
  const base=testBaseline(dir);
  assert.notEqual(base,dir);
  const archives=await readPair(dir,json(dir,'package.json').dshTestPair);
  const files=projectPair(base,archives);
  for(const [f,expected] of Object.entries(files)){
    if(typeof expected==='string')assert.equal(text(dir,f),expected);
    else assert.deepEqual(json(dir,f),expected);
  }
  assert.equal(text(dir,'candidate-sources.json'),text(base,'candidate-sources.json'));
  for(const [role,name] of specs){
    const path=join(dir,'node_modules',name,'package.json');
    assert.deepEqual(JSON.parse(readFileSync(path,'utf8')),archives[role].metadata);
    if(role==='pack')assert.equal(realpathSync(createRequire(path).resolve('agent-mc-world/package.json')),
      realpathSync(join(dir,'node_modules/agent-mc-world/package.json')));
  }
  await assertCoreIncludesViewer(join(dir,'node_modules/agent-mc-world'));
  return archives;
}

export async function runPair(args){
  const {values:v}=parseArgs({args,options:{core:{type:'string'},'core-sha256':{type:'string'},
    pack:{type:'string'},'pack-sha256':{type:'string'},offline:{type:'boolean'},cache:{type:'string'}}});
  const cli=process.env.npm_execpath;
  if(!cli||specs.some(([role])=>!v[role]||!v[role+'-sha256'])||Number(process.versions.node.split('.')[0])<24)
    throw Error('Use Node 24 and npm run test:pair -- --core archive --core-sha256 HEX --pack archive --pack-sha256 HEX [--offline] [--cache dir]');
  assertReleaseTree(json(root,'package.json'));
  const work=await mkdtemp(join(tmpdir(),'dsh-sdk-pair-'));
  try{
    // Profile fixtures must not resolve a missing dependency from the adapter's node_modules.
    const dir=join(work,'adapter'),home=join(work,'test-home');
    await mkdir(dir);
    await mkdir(home);
    const base=join(dir,'release-baseline');
    const env={
      ...Object.fromEntries(Object.entries(process.env).filter(([k])=>/^(path|systemroot|comspec|pathext|windir)$/i.test(k))),
      HOME:home,USERPROFILE:home,TEMP:home,TMP:home,TMPDIR:home,npm_config_cache:join(home,'cache'),
      npm_config_userconfig:join(home,'user.npmrc'),npm_config_globalconfig:join(home,'global.npmrc'),
      npm_config_update_notifier:'false',...(v.offline?{npm_config_offline:'true'}:{})
    };
    const run=(...params)=>execFileSync(process.execPath,params,{cwd:dir,stdio:'inherit',windowsHide:true,env});
    for(const [role] of specs)copyFileSync(resolve(v[role]),join(dir,role+'.tgz'));
    const archives=await readPair(dir,{core:v['core-sha256'],pack:v['pack-sha256']});
    await copySources(root,dir);
    for(const folder of ['src','lib/plugins'])await mkdir(join(base,folder),{recursive:true});
    for(const f of baselineFiles)copyFileSync(join(root,f),join(base,f));
    for(const [f,value] of Object.entries(projectPair(base,archives)))
      writeFileSync(join(dir,f),typeof value==='string'?value:JSON.stringify(value,null,2)+'\n');
    for(const [role,{metadata,sha256}] of Object.entries(archives))console.log(role,metadata.name,metadata.version,sha256);
    run(cli,'ci','--include=dev','--include=optional','--ignore-scripts','--no-audit','--no-fund',
      ...(v.cache?['--cache',resolve(v.cache)]:[]));
    run(cli,'ls','--all','agent-mc-world','agent-mc-qiandengji');
    run('scripts/build-harness.mjs');
    await verifyInstalledPair(dir);
    console.log('Verified both installed packages, shared SDK, Viewer and Web Console');
    if(archives.core.metadata.exports?.['./autonomy']){
      const report=JSON.parse(execFileSync(process.execPath,['test/fixtures/body-world-evidence.mjs','--strict'],
        {cwd:dir,env,encoding:'utf8',maxBuffer:16*1024*1024,windowsHide:true}));
      assert.equal(report.coreVersion,archives.core.metadata.version);
      assert.equal(report.mode,'strict');
      assert.ok(report.summary.total>0&&report.summary.failed===0);
      console.log('Strict world evidence (simulated bodies)',report.summary);
    }
    run('--test','--test-reporter=tap','--test-concurrency=3','test/*.test.mjs');
  }finally{await rm(work,{recursive:true,force:true,maxRetries:5})}
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url)
  await runPair(process.argv.slice(2));
