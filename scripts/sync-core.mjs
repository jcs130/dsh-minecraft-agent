/** Update the two core paths from the same published Viewer release. No live
 * process is touched. A failed check never changes the source pins. */
import {createHash} from 'node:crypto';
import {existsSync,readFileSync,writeFileSync,renameSync,unlinkSync} from 'node:fs';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {extract} from 'tar';
import {assertCoreIncludesViewer} from '../src/managed-core.mjs';

const repo='https://github.com/jcs130/minecraft-ai-friend';
export const upstream='https://raw.githubusercontent.com/jcs130/cortico-world-qiandengji/main/vendor/core-source.json';
const root=fileURLToPath(new URL('../',import.meta.url));
const json=x=>JSON.stringify(x,null,2)+'\n';
const read=f=>readFileSync(join(root,f),'utf8').replaceAll('\r\n','\n');
const hash=(data,algorithm='sha256',encoding='hex')=>createHash(algorithm).update(data).digest(encoding);
const coreName='agent-mc-world';
const release=/^0\.5\.7-rc\.160-preview\.([1-9]\d{0,7})$/;
export function validateSource(source,current) {
  const next=release.exec(source?.version),old=release.exec(current?.version);
  if(!next||!old||Number(next[1])<Number(old[1]))throw Error('Refusing a downgrade, non-release or an unreviewed SDK line');
  const name=coreName+'-'+source.version+'.tgz';
  if(source.repository!==repo||source.sourceDirectory!=='packages/agent-mc-world'||
     source.sourcePushed!==true||source.channel!=='github-prerelease'||source.viewerIncluded!==true||
     source.viewer?.mode!=='bundled'||!/^[0-9a-f]{64}$/.test(source.viewer?.sourceSHA256)||
     !/^[0-9a-f]{40}$/.test(source.sourceCommit)||!/^[0-9a-f]{64}$/.test(source.sha256)||
     source.assetUrl!==repo+'/releases/download/agent-mc-world-v'+source.version+'/'+name)
    throw Error('Untrusted release identity, source or Viewer metadata');
  if(current.version===source.version&&(current.sha256!==source.sha256||current.commit!==source.sourceCommit||current.url!==source.assetUrl))
    throw Error('Refusing a different archive for the same version');
  return name;
}
export async function verifyCore(bytes,source) {
  if(hash(bytes)!==source.sha256)throw Error('Core SHA-256 mismatch');
  const folder=await mkdtemp(join(tmpdir(),'dsh-viewer-check-'));
  try{
    const archive=join(folder,'source.tgz');
    await writeFile(archive,bytes);
    const entries=new Set();let invalid=false;
    await extract({file:archive,cwd:folder,strip:1,strict:true,preservePaths:false,
      filter:(p,entry)=>{
        if(!p.startsWith('package/')||p.includes('\\')||p.split('/').includes('..')||!['File','Directory'].includes(entry.type))
          {invalid=true;return false}
        if(entries.has(p)){invalid=true;return false}
        entries.add(p);
        return true;
      }});
    if(invalid)throw Error("Unexpected or duplicate core archive member");
    const metadata=JSON.parse(await readFile(join(folder,'package.json'),'utf8'));
    if(metadata.name!==coreName||metadata.version!==source.version)throw Error('Wrong SDK inside archive');
    for(const entry of ['./client','./mcp','./decisions','./learning','./package.json']){
      const exp=metadata.exports?.[entry],path=typeof exp==='string'?exp:exp?.default??exp?.import;
      if(!path?.startsWith('./')||!entries.has('package/'+path.slice(2)))throw Error('Missing SDK entry '+entry);
    }
    const build=JSON.parse(await readFile(join(folder,'dist/build.json'),'utf8'));
    if(build.viewer?.sha256!==source.viewer.sourceSHA256)throw Error('Bundled Viewer source mismatch');
    const viewer=await assertCoreIncludesViewer(folder);
    return {metadata,viewer,integrity:'sha512-'+hash(bytes,'sha512','base64')};
  }finally{await rm(folder,{recursive:true,force:true})}
}

async function fetchBytes(url,limit) {
  const response=await fetch(url,{signal:AbortSignal.timeout(180000),redirect:'follow'});
  if(!response.ok||!['raw.githubusercontent.com','github.com','release-assets.githubusercontent.com','objects.githubusercontent.com'].includes(new URL(response.url).hostname)||
     !response.url.startsWith('https://'))throw Error('GitHub release download failed: '+response.status);
  const chunks=[];let size=0;
  for await(const chunk of response.body){
    if((size+=chunk.byteLength)>limit)throw Error('Unexpected download size');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
export function constants(text,values){
  for(const [key,v] of Object.entries(values)){
    const re=new RegExp("^export const "+key+" = '[^']+';$",'gm');
    if(text.match(re)?.length!==1)throw Error('Pin definition missing or ambiguous: '+key);
    text=text.replace(re,"export const "+key+" = '"+v+"';");
  }
  return text;
}
export function assertReleaseTree(pkg){
  if(pkg.private || Object.hasOwn(pkg,'dshTestPair'))throw Error('Private SDK test trees cannot be synchronized or released');
}
export function proposeRelease(source,archive,result){
  return planRelease(source,archive,result,read);
}
export function planRelease(source,archive,result,read){
  const sources=JSON.parse(read('candidate-sources.json')),core=sources.candidates.find(c=>c.role==='core');
  const file=validateSource(source,core);
  if(hash(archive)!==source.sha256||result.integrity!=='sha512-'+hash(archive,'sha512','base64'))throw Error('Archive changed after verification');
  const pkg=JSON.parse(read('package.json')),lock=JSON.parse(read('package-lock.json'));
  assertReleaseTree(pkg);
  const locked=lock.packages['node_modules/'+coreName],installed=lock.packages[''].dependencies;
  if(locked.version!==core.version||locked.resolved!==core.url||locked.integrity!==core.integrity||
     installed[coreName]!==core.url||pkg.dependencies[coreName]!==core.url)throw Error('Existing core pins are inconsistent');
  checkGraph(result.metadata,locked);
  if(sources.viewer.sha256!==source.viewer.sourceSHA256||sources.viewer.commit!==result.viewer.viewerCommit)
    throw Error('Review the new Viewer source before synchronizing');
  installed[coreName]=pkg.dependencies[coreName]=source.assetUrl;
  Object.assign(locked,{resolved:source.assetUrl,version:source.version,integrity:result.integrity});
  Object.assign(core,{version:source.version,commit:source.sourceCommit,url:source.assetUrl,sha256:source.sha256,
    integrity:result.integrity,artifactFile:file});
  const next=constants(read('src/managed-core.mjs'),{MANAGED_CORE_VERSION:source.version,
    MANAGED_CORE_SOURCE_SHA256:source.sha256,CORE_URL:source.assetUrl});
  return {'package.json':json(pkg),'package-lock.json':json(lock),'candidate-sources.json':json(sources),
    'src/managed-core.mjs':next,'lib/plugins/managed-core.mjs':next};
}
// Do not accept a new dependency graph or install hooks on an unattended sync.
export function checkGraph(metadata,locked){
  for(const field of ['dependencies','peerDependencies','optionalDependencies','bin','engines','os','cpu']){
    // npm normalizes './bin/foo' to 'bin/foo' in lockfileVersion 3.
    const sorted=o=>JSON.stringify(Object.entries(o??{}).map(([k,v])=>
      [k,field==='bin'&&typeof v==='string'?v.replace(/^\.\//,''):v]).sort(([a],[b])=>a.localeCompare(b)));
    if(sorted(metadata[field])!==sorted(locked[field]))throw Error('Review the new SDK '+field+' before refreshing the lock');
  }
  if(['preinstall','install','postinstall'].some(k=>metadata.scripts?.[k]))throw Error('New SDK install hook requires review');
}
function apply(files){
  const backups=new Map(),staged=[];
  try{
    for(const [name,text] of Object.entries(files)){
      const path=join(root,name),temp=path+'.sync-'+process.pid;
      writeFileSync(temp,text,{flag:'wx'});staged.push([path,temp]);
    }
    for(const [path,temp] of staged){backups.set(path,readFileSync(path));renameSync(temp,path)}
  }catch(err){
    for(const [path,original] of backups)writeFileSync(path,original);
    throw err;
  }finally{for(const [,temp] of staged)if(existsSync(temp))unlinkSync(temp)}
}
export async function syncCore(args,{stage}={}){
  assertReleaseTree(JSON.parse(read('package.json')));
  const options={};
  for(let i=0;i<args.length;i++){
    const name=args[i];
    if(name==='--apply')options.apply=true;
    else if(['--source','--archive'].includes(name)&&args[i+1]&&!args[i+1].startsWith('-'))options[name.slice(2)]=args[++i];
    else throw Error('Usage: npm run core:sync -- [--apply] [--source core-source.json] [--archive release.tgz]');
  }
  const source=JSON.parse(options.source?await readFile(resolve(options.source),'utf8'):String(await fetchBytes(upstream,32768)));
  const current=JSON.parse(read('candidate-sources.json')).candidates.find(c=>c.role==='core');
  validateSource(source,current);
  const bytes=options.archive?await readFile(resolve(options.archive)):await fetchBytes(source.assetUrl,256*1024*1024);
  const verified=await verifyCore(bytes,source);
  const proposed=proposeRelease(source,bytes,verified);
  const changed=Object.fromEntries(Object.entries(proposed).filter(([f,text])=>read(f)!==text));
  if(stage)await stage({bytes,proposed,source});
  if(options.apply)apply(changed);
  return {mode:options.apply?'sync':'check',before:current.version,version:source.version,sha256:source.sha256,
    viewer:verified.viewer,changes:Object.keys(changed)};
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url)
  console.log(JSON.stringify(await syncCore(process.argv.slice(2)),null,2));
