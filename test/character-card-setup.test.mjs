import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {createQuickSetup,retrievalEmbeddingsFor} from '../src/quick-setup.mjs';
import {conversationDirectory} from '../src/profile-settings.mjs';
import {CharacterCards,boundCharacterCard} from '../src/character-cards.mjs';
const profileRequire=createRequire(resolve(process.env.MC_DSH_PROFILE??'.','package.json'));
const adapterRequire=createRequire(profileRequire.resolve('@jcs130/dsh-minecraft-agent/package.json'));
const {parseMinecraftServerAddress}=await import(pathToFileURL(adapterRequire.resolve('agent-mc-world/client')));

const input={address:'example.test:25565',username:'CardAgent',auth:'offline',version:'1.21.11',goal:''};
async function fixture(t,directory){
  directory??=await mkdtemp(join(tmpdir(),'dsh-mc-cards-'));const launches=[];let port=19000;
  const setup=await createQuickSetup({directory,parseAddress:parseMinecraftServerAddress,selection:()=>({provider:'p',model:'m'}),
    modelInfo:async()=>({context:{contextWindow:131072}}),allocatePort:async()=>++port,
    launch:config=>{launches.push(config);return{ready:Promise.resolve(),async dispose(){}};}});
  t.after(async()=>{await setup.close();});
  return {setup,directory,launches,read:async()=>JSON.parse(await readFile(join(directory,'quick-setup.json'),'utf8'))};
}
async function settled(setup){for(let i=0;i<200&&setup.snapshot().phase==='opening';i++)await new Promise(r=>setTimeout(r,5));return setup.snapshot();}

test('saving binds a character card whose persona, memory identity and memory survive later saves',async t=>{
  const f=await fixture(t);t.after(()=>rm(f.directory,{recursive:true,force:true}));
  const state=await f.setup.save({...input,name:'可米',personality:'好奇',backstory:'村庄长大'});
  const {config}=await f.read();
  assert.ok(config.characterId);assert.equal(config.characterCardDir,join(f.directory,'characters',config.characterId));
  assert.equal(config.minecraft.memoryAgentId,'char:'+config.characterId);
  assert.equal(state.fields.characterId,config.characterId);
  assert.deepEqual(state.characters.map(c=>c.name),['可米']);
  const cards=new CharacterCards(f.directory);
  cards.remember(config.characterId,{kind:'relationship',text:'主人叫小李'});
  await f.setup.save({...input,personality:'更勇敢'});
  const again=(await f.read()).config;
  assert.equal(again.characterId,config.characterId);assert.equal(again.minecraft.memoryAgentId,config.minecraft.memoryAgentId);
  assert.equal(cards.read(config.characterId).personality,'更勇敢');
  assert.match(await readFile(again.personaFile,'utf8'),/主人叫小李/);
  assert.deepEqual(boundCharacterCard(again)?.id,config.characterId);
  assert.equal(boundCharacterCard({...again,characterCardDir:join(f.directory,'elsewhere')}),null);
});

test('a different server account can continue the same card; switching cards on a live session requires a new session',async t=>{
  const f=await fixture(t);t.after(()=>rm(f.directory,{recursive:true,force:true}));
  await f.setup.save({...input,name:'可米',personality:'好奇'});
  const first=(await f.read()).config;
  const other=await f.setup.save({address:'other.example.test:25565',username:'CardAgent2',auth:'offline',characterId:first.characterId});
  const second=(await f.read()).config;
  assert.notEqual(second.dataDir,first.dataDir);
  assert.equal(second.characterId,first.characterId);assert.equal(second.minecraft.memoryAgentId,first.minecraft.memoryAgentId);
  assert.equal(other.fields.name,'可米');assert.equal(other.fields.personality,'好奇');
  // Simulate an existing DSH session on the second account.
  await writeFile(join(conversationDirectory(second.dataDir,second.sessionKey),'session-id.txt'),'00000000-0000-4000-8000-000000000000');
  await assert.rejects(f.setup.save({address:'other.example.test:25565',username:'CardAgent2',auth:'offline',characterId:'new'}),/更换角色卡/);
  await f.setup.save({address:'other.example.test:25565',username:'CardAgent2',auth:'offline',characterId:'new',newSession:true,name:'新人'});
  const third=(await f.read()).config;
  assert.notEqual(third.characterId,first.characterId);assert.notEqual(third.sessionKey,second.sessionKey);
  assert.equal(new CharacterCards(f.directory).read(first.characterId).name,'可米');
});

test('legacy setups migrate onto a card without changing their memory identity, and start refreshes the persona memory',async t=>{
  const f=await fixture(t);t.after(()=>rm(f.directory,{recursive:true,force:true}));
  await f.setup.save(input);
  const saved=await f.read();
  delete saved.config.characterId;delete saved.config.characterCardDir;saved.config.minecraft.memoryAgentId='legacy-memory-id';
  await writeFile(join(f.directory,'quick-setup.json'),JSON.stringify(saved));
  await rm(join(f.directory,'characters'),{recursive:true,force:true});
  await f.setup.close();
  const g=await fixture(t,f.directory);
  assert.equal(g.setup.snapshot().fields.characterId,'');
  await g.setup.configure(input);await settled(g.setup);
  const migrated=(await g.read()).config;
  assert.ok(migrated.characterId);assert.equal(migrated.minecraft.memoryAgentId,'legacy-memory-id');
  assert.equal(new CharacterCards(g.directory).read(migrated.characterId).memoryAgentId,'legacy-memory-id');
  assert.equal(g.launches.at(-1).characterId,migrated.characterId);
  await g.setup.stop();
  new CharacterCards(g.directory).remember(migrated.characterId,{kind:'plan',text:'约定去下界'});
  await g.setup.configure(input);await settled(g.setup);
  assert.match(await readFile(migrated.personaFile,'utf8'),/约定去下界/);
});

test('card RPC exports, imports, duplicates, refuses deleting the bound card and curates memory',async t=>{
  const f=await fixture(t);t.after(()=>rm(f.directory,{recursive:true,force:true}));
  await f.setup.save({...input,name:'可米'});
  const id=(await f.read()).config.characterId;
  const exported=(await f.setup.card({op:'export',id})).export;
  const imported=await f.setup.card({op:'import',json:JSON.stringify(exported)});
  assert.notEqual(imported.card.id,id);assert.equal(imported.state.characters.length,2);
  const st=await f.setup.card({op:'import',json:JSON.stringify({spec:'chara_card_v2',data:{name:'Sera',description:'{{char}} guards {{user}}',scenario:'forest'}})});
  assert.equal(st.card.name,'Sera');
  const dup=await f.setup.card({op:'duplicate',id});assert.match(dup.card.name,/副本/);
  await assert.rejects(f.setup.card({op:'delete',id}),/CHARACTER_IN_USE/);
  await f.setup.card({op:'delete',id:dup.card.id});
  const added=await f.setup.card({op:'remember',id,kind:'preference',text:'喜欢蓝色'});
  assert.equal(added.entries[0].text,'喜欢蓝色');
  const removed=await f.setup.card({op:'forget',id,entryId:added.entries[0].id});assert.equal(removed.entries.length,0);
  await assert.rejects(f.setup.card({op:'export',id:'../../etc'}),/INVALID_CHARACTER/);
  await assert.rejects(f.setup.card({op:'import',json:'{}'}),/INVALID_CHARACTER_FILE/);
});

test('vector notebook settings also enable core retrieval embeddings only for compatible endpoints',async t=>{
  const base={notebookMode:'vector',embeddingModel:'text-embedding-v4',embeddingKeyEnv:'EMBED_KEY'};
  assert.deepEqual(retrievalEmbeddingsFor({...base,embeddingEndpoint:'https://api.example.test/v1/embeddings'}),
    {endpoint:'https://api.example.test/v1/embeddings',model:'text-embedding-v4',apiKeyEnv:'EMBED_KEY'});
  assert.ok(retrievalEmbeddingsFor({...base,embeddingEndpoint:'http://127.0.0.1:8080/v1/embeddings'}));
  for(const embeddingEndpoint of ['http://10.0.0.2/v1/embeddings','https://api.example.test/v1/embed','https://u:p@api.example.test/v1/embeddings'])
    assert.equal(retrievalEmbeddingsFor({...base,embeddingEndpoint}),undefined);
  assert.equal(retrievalEmbeddingsFor({...base,notebookMode:'local-vector',embeddingEndpoint:'https://api.example.test/v1/embeddings'}),undefined);
  const f=await fixture(t);t.after(()=>rm(f.directory,{recursive:true,force:true}));
  await f.setup.save({...input,...base,embeddingEndpoint:'https://api.example.test/v1/embeddings'});
  const {config}=await f.read();
  assert.deepEqual(config.minecraft.retrievalEmbeddings,{endpoint:'https://api.example.test/v1/embeddings',model:'text-embedding-v4',apiKeyEnv:'EMBED_KEY'});
  assert.equal(existsSync(join(f.directory,'characters',config.characterId,'card.json')),true);
});
