/** Read-only release gate: inspect the actual DSH profile, not an npm dev checkout. */
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {existsSync,lstatSync,readFileSync,realpathSync} from 'node:fs';
import {dirname,isAbsolute,join} from 'node:path';
import {CORE_URL,SERVER_PACK_VERSION,assertCoreIncludesViewer,MANAGED_CORE_SOURCE_SHA256,MANAGED_CORE_VERSION} from '../src/managed-core.mjs';

function verifyZod(coreMetadataPath, metadata) {
  const version = metadata.dependencies?.zod;
  if (!version) return;
  const requireCore = createRequire(coreMetadataPath);
  const anchor = requireCore.resolve('zod/package.json');
  const pkg = JSON.parse(readFileSync(anchor, 'utf8'));
  assert.equal(pkg.version, version, 'Installed Zod differs from its core pin');
  const esm = pkg.exports?.['.']?.import;
  const entry = typeof esm === 'string' && join(dirname(anchor), esm);
  assert.ok(entry && existsSync(entry) && lstatSync(entry).isFile(), 'Installed Zod ESM entry is missing');
}

const [profile,...flags]=process.argv.slice(2);
assert.ok(profile&&isAbsolute(profile),'Usage: node scripts/verify-installed-core.mjs <absolute DSH profile> [--require-server-pack] [--require-managed-core]');
assert.ok(flags.every(flag=>flag==='--require-server-pack'||flag==='--require-managed-core'),'Unknown verification option');
const local=createRequire(join(realpathSync(profile),'package.json'));
const anchor=local.resolve('@jcs130/dsh-minecraft-agent/package.json'),plugin=createRequire(anchor);
const pkg=JSON.parse(readFileSync(anchor,'utf8'));
const coreAnchor=realpathSync(plugin.resolve('agent-mc-world/package.json'));
const core=JSON.parse(readFileSync(coreAnchor,'utf8'));
assert.equal(core.name,'agent-mc-world');
assert.equal(core.version,MANAGED_CORE_VERSION);
assert.equal(core.version,pkg.dependencies['agent-mc-world']===CORE_URL?MANAGED_CORE_VERSION:pkg.dependencies['agent-mc-world'],'Installed core differs from the adapter pin');
assert.equal(core.dependencies?.tsx,undefined,'Production core must not require the development loader');
const viewer=await assertCoreIncludesViewer(dirname(coreAnchor),'node_modules/agent-mc-world');
const managedRoot=join(dirname(anchor),'assets/managed-core');
const manifestPath=join(managedRoot,'manifest.json');
const managedCoreDir=join(managedRoot,'package');
const requireManaged=flags.includes('--require-managed-core');
let managedCoreVersion=null;
if(requireManaged||existsSync(manifestPath)||existsSync(managedCoreDir)){
 assert.ok(existsSync(manifestPath)&&lstatSync(manifestPath).isFile(),'Managed core manifest is missing');
 assert.ok(existsSync(managedCoreDir)&&lstatSync(managedCoreDir).isDirectory(),'Managed core package is missing');
 const manifest = JSON.parse(readFileSync(manifestPath,'utf8'));
 assert.ok(manifest?.schema===1&&manifest.layout==='prepared'&&manifest.viewerIncluded===true
  &&typeof manifest.version==='string'&&typeof manifest.sourceSHA256==='string'
  &&/^[a-f0-9]{64}$/.test(manifest.sourceSHA256),'Invalid managed core manifest');
 assert.equal(manifest.version,MANAGED_CORE_VERSION,'Managed core differs from the release pin');
 assert.equal(manifest.sourceSHA256,MANAGED_CORE_SOURCE_SHA256,'Managed core source hash differs from the release pin');
 const managedMetadata=JSON.parse(readFileSync(join(managedCoreDir,'package.json'),'utf8'));
 assert.equal(managedMetadata.name,'agent-mc-world','Invalid managed core package identity');
 assert.equal(managedMetadata.version,manifest.version,'Managed core version differs from its manifest');
 if(requireManaged){
  verifyZod(coreAnchor,core);
  verifyZod(join(managedCoreDir,'package.json'),managedMetadata);
  assert.equal(coreAnchor,realpathSync(join(dirname(anchor),'node_modules/agent-mc-world/package.json')));
  for(const file of [coreAnchor,join(managedCoreDir,'package.json')]){
   const resolve=createRequire(file);
   assert.equal(resolve(join(dirname(resolve.resolve('vec3')),'package.json')).version,'0.2.0');
   assert.equal(resolve('zod/package.json').version,'4.6.6');
   assert.equal(realpathSync(resolve.resolve('agent-mc-world/package.json')),realpathSync(file));
  }
 }
 await assertCoreIncludesViewer(managedCoreDir,'assets/managed-core/package');
 managedCoreVersion=managedMetadata.version;
}
let serverPackVersion=null,sharedPhysicalCore=null;
try{
 const entry=plugin.resolve('agent-mc-qiandengji'),pack=createRequire(entry);
 const manifest=JSON.parse(readFileSync(join(dirname(dirname(entry)),'package.json'),'utf8'));
 assert.equal(manifest.name,'agent-mc-qiandengji');
 assert.equal(realpathSync(pack.resolve('agent-mc-world/package.json')),coreAnchor,'Server pack installs another core');
 assert.equal(manifest.version,SERVER_PACK_VERSION);
 assert.equal(pack(join(dirname(pack.resolve('vec3')),'package.json')).version,'0.2.0');
 serverPackVersion=manifest.version;sharedPhysicalCore=true;
}catch(error){
 if(error.code!=='MODULE_NOT_FOUND'||!error.message.includes("'agent-mc-qiandengji'"))throw error;
 assert.ok(!flags.includes('--require-server-pack'),'Required server pack is missing');
}
console.log(JSON.stringify({adapterVersion:pkg.version,coreVersion:core.version,managedCoreVersion,viewerIncluded:viewer.viewerIncluded,productionTsxDependency:false,
 serverPackVersion,sharedPhysicalCore,readOnly:true,modelRequests:0,gameConnections:0},null,2));
