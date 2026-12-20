/** Build from a copy. Only expose a tarball after installing it as an end user. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {cp,copyFile,lstat,mkdir,mkdtemp,readFile,readdir,rm,writeFile,constants} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename,join,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {assertReleaseTree,syncCore} from './sync-core.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
const load=async file=>JSON.parse(await readFile(file,'utf8'));

export async function emptyOutput(path){
  const target=resolve(path);
  await mkdir(target,{recursive:true});
  if(!(await lstat(target)).isDirectory()||(await readdir(target)).length)
    throw Error('Choose an empty output directory outside the source tree');
  return target;
}

export async function copySources(source,dest){
  // Copy just the distribution and test inputs, without npm state, profiles,
  // credentials or sibling projects. Do not follow a link outside this tree.
  const pkg=await load(join(source,'package.json'));
  const inputs=new Set(['package.json','package-lock.json','tsconfig.json','src','scripts','test','lib',
    'bin','market','tools','docs','README.md','cordis.legacy.patch.yml',...pkg.files.map(f=>f.split('/')[0])]);
  for(const item of inputs){
    if(!/^[a-z0-9][a-z0-9._-]*$/i.test(item))throw Error('Unexpected source input '+item);
    await cp(join(source,item),join(dest,item),{recursive:true,filter:async path=>{
      if(['node_modules','.git','.env'].includes(basename(path)))return false;
      if((await lstat(path)).isSymbolicLink())throw Error('Review source link '+basename(path));
      return true;
    }});
  }
}

export function checkProfile(actual,expected){
  assert.equal(actual.adapterVersion,expected.adapter);
  assert.equal(actual.coreVersion,expected.core);
  assert.equal(actual.managedCoreVersion,expected.core);
  assert.equal(actual.serverPackVersion,expected.pack);
  assert.equal(actual.viewerIncluded,true);
  assert.equal(actual.sharedPhysicalCore,true);
  assert.equal(actual.productionTsxDependency,false);
  return actual;
}

// The original Viewer baseline predates BodyAdapter. Require strict world
// evidence as soon as an SDK declares the shared autonomy interface.
export function packedSdkGate(installed,source,archive){
  assert.equal(installed.name,'agent-mc-world');
  assert.equal(installed.version,source.version);
  if(!Object.hasOwn(installed.exports??{},'./autonomy'))return null;
  return ['scripts/test-packed-sdk.mjs','--tgz',archive,'--version',source.version,
    '--sha256',source.sha256,'--require-viewer','--strict-world'];
}

export async function release(args){
  const [to,...options]=args;
  const cli=process.env.npm_execpath;
  if(!to||to.startsWith('-')||!cli||options.some((v,i)=>i%2===0&&!['--source','--archive'].includes(v))||
     options.includes('--apply')||Number(process.versions.node.split('.')[0])<24)
    throw Error('Use Node 24 and npm run release:verified -- <empty directory> [--source file] [--archive file]');
  assertReleaseTree(await load(join(root,'package.json')));
  const output=await emptyOutput(to);
  const work=await mkdtemp(join(tmpdir(),'dsh-verify-')),build=join(work,'plugin'),profile=join(work,'profile');
  const env={...process.env};
  for(const name of ['DSH_RUNTIME','MC_DSH_PROFILE','HARNESS2_TEST_WORKER','NODE_PATH'])delete env[name];
  const run=(cwd,args,report=false)=>execFileSync(process.execPath,args,
    {cwd,env,windowsHide:true,encoding:'utf8',maxBuffer:32*1024*1024,stdio:report?['ignore','pipe','inherit']:'inherit'});
  const npm=(cwd,...params)=>run(cwd,[cli,...params]);
  try{
    await mkdir(build);await mkdir(profile);await copySources(root,build);
    const core=join(work,'agent-mc-world.tgz');
    const sync=await syncCore(options,{stage:async({bytes,proposed})=>{
      await writeFile(core,bytes,{flag:'wx'});
      for(const [path,text] of Object.entries(proposed))await writeFile(join(build,path),text);
    }});
    console.log('Verified upstream',sync);
    const pkg=await load(join(build,'package.json'));
    const lock=await load(join(build,'package-lock.json'));
    const flags=['--ignore-scripts','--no-audit','--no-fund'];
    npm(build,'ci',...flags);
    npm(build,'run','build');
    npm(build,'test');
    const gate=packedSdkGate(await load(join(build,'node_modules/agent-mc-world/package.json')),sync,core);
    if(gate)run(build,gate);
    const dist=join(work,'dist');
    npm(build,'run','pack:managed','--',core,dist);
    const files=await readdir(dist);
    assert.equal(files.length,1);
    const [filename]=files;
    assert.equal(filename,pkg.name.replace(/^@/,'').replace('/','-')+'-'+pkg.version+'.tgz');
    const path=join(dist,filename);
    const peers=Object.fromEntries(Object.keys(pkg.peerDependencies).map(name=>[name,lock.packages['node_modules/'+name].version]));
    await writeFile(join(profile,'package.json'),JSON.stringify({name:'minecraft-profile-check',private:true,dependencies:peers}));
    npm(profile,'install',...flags,'--save-exact',path);
    const report=JSON.parse(run(build,['scripts/verify-installed-core.mjs',profile,
      '--require-server-pack','--require-managed-core'],true));
    checkProfile(report,{adapter:pkg.version,core:sync.version,pack:lock.packages['node_modules/agent-mc-qiandengji'].version});
    const hash=createHash('sha256');
    for await(const chunk of createReadStream(path))hash.update(chunk);
    const digest=hash.digest('hex');
    await emptyOutput(output);
    const checksum=join(output,filename+'.sha256');
    await writeFile(checksum,digest+'  '+filename+'\n',{flag:'wx'});
    try{await copyFile(path,join(output,filename),constants.COPYFILE_EXCL);}
    catch(error){await rm(checksum,{force:true});throw error;}
    return {filename,sha256:digest,coreSha256:sync.sha256,installed:report};
  }finally{await rm(work,{recursive:true,force:true,maxRetries:4});}
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url)
  console.log(JSON.stringify(await release(process.argv.slice(2)),null,2));
