import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {crc32,deflateSync} from 'node:zlib';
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

function skinPng(height=64){
  const chunk=(type,data)=>{
    const body=Buffer.concat([Buffer.from(type),data]);
    const size=Buffer.alloc(4),crc=Buffer.alloc(4);
    size.writeUInt32BE(data.length);crc.writeUInt32BE(crc32(body));
    return Buffer.concat([size,body,crc]);
  };
  const header=Buffer.alloc(13);
  header.writeUInt32BE(64);header.writeUInt32BE(height,4);header[8]=8;header[9]=6;
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',header),
    chunk('IDAT',deflateSync(Buffer.alloc((64*4+1)*height))),chunk('IEND',Buffer.alloc(0))]);
}

test('owner can create and preview a validated card without any account, session or connection',async t=>{
  const f=await fixture(t);t.after(()=>rm(f.directory,{recursive:true,force:true}));
  const skinPngBase64=skinPng().toString('base64');
  for(const invalid of [{name:''},{name:'   '},{name:'X'.repeat(81)},{name:'A',personaPreset:'other'},
    {name:'A',initialMemory:'a'.repeat(6001)},{name:'A',skinPngBase64:'abcd'}])
    await assert.rejects(f.setup.card({op:'create',...invalid}),/INVALID_(NAME|SKIN|PROFILE)/);
  assert.equal(f.setup.snapshot().characters.length,0);
  const {card,state}=await f.setup.card({op:'create',name:' 风 ',personality:'开朗',backstory:'山里长大',initialMemory:'喜欢猫',
    skinModel:'slim',skinPngBase64,username:'ignored',loginPassword:'not-exported',memoryAgentId:'ignored'});
  assert.deepEqual(card,{id:card.id,name:'风'});
  assert.equal(state.fields,null);assert.equal(state.phase,'unconfigured');assert.equal(state.skinPreview,null);
  assert.equal(state.characters[0].personality,'开朗');assert.equal(state.characters[0].skinModel,'slim');
  assert.equal(existsSync(join(f.directory,'quick-setup.json')),false);assert.equal(existsSync(join(f.directory,'agents')),false);
  assert.equal(f.launches.length,0);
  assert.deepEqual(await f.setup.card({op:'preview',id:card.id}),{skinPreview:'data:image/png;base64,'+skinPngBase64});
  const other=await f.setup.card({op:'create',name:'云',personaPreset:'naruto'});
  assert.deepEqual(await f.setup.card({op:'preview',id:other.card.id}),{skinPreview:null});
  await assert.rejects(f.setup.card({op:'preview',id:'../agents'}),/INVALID_CHARACTER/);
  const cards=new CharacterCards(f.directory);
  assert.match(cards.read(other.card.id).personality,/漩涡鸣人/);
  assert.equal(cards.read(card.id).memoryAgentId,'char:'+card.id);
  assert.doesNotMatch(JSON.stringify(cards.export(card.id)),/ignored|not-exported/);
});

test('a full old form cannot transfer a card skin, task, persona or memory to a different or fresh card',async t=>{
  const f=await fixture(t);t.after(()=>rm(f.directory,{recursive:true,force:true}));
  const cards=new CharacterCards(f.directory);
  const before=await f.setup.save({...input,name:'老角色',personality:'谨慎',initialMemory:'旧的家',goal:'原任务',
    backstory:'旧故事',skinModel:'slim',skinPngBase64:skinPng().toString('base64')});
  const id=before.fields.characterId;
  cards.remember(id,{kind:'plan',text:'原来的约定'});
  const other=cards.create({name:'新角色',personality:'直率'});
  cards.remember(other.id,{kind:'plan',text:'新的约定'});
  const next=await f.setup.save({...before.fields,characterId:other.id});
  const {config}=await f.read();
  assert.equal(next.fields.name,'新角色');assert.equal(next.fields.personality,'直率');assert.equal(next.fields.backstory,'');
  assert.equal(next.fields.skinModel,'classic');assert.equal(next.skinPreview,null);assert.equal(next.fields.hasStoredSkin,false);
  assert.equal(config.minecraft.localSkinEnabled,false);assert.equal(config.minecraft.memoryAgentId,other.memoryAgentId);
  assert.equal(existsSync(join(config.dataDir,'body','minecraft-skin-bot.png')),false);
  assert.equal(config.goal,undefined);
  const persona=await readFile(config.personaFile,'utf8');
  assert.match(persona,/新的约定/);assert.doesNotMatch(persona,/原来的约定|旧的家|旧故事|老角色/);
  const restored=await f.setup.save({...input,characterId:id});
  assert.deepEqual(await readFile(join(config.dataDir,'body','minecraft-skin-bot.png')),skinPng());
  assert.equal(restored.fields.useLocalSkin,true);assert.equal(restored.fields.name,'老角色');
  const fresh=await f.setup.save({...restored.fields,characterId:'new'});
  assert.equal(fresh.fields.name,input.username);assert.equal(fresh.fields.personality,'');
  assert.equal(fresh.fields.initialMemory,'');assert.equal(fresh.fields.useLocalSkin,false);
  assert.deepEqual(cards.memory(fresh.fields.characterId).entries,[]);assert.deepEqual(cards.readSkin(id),skinPng());
  assert.equal(cards.readSkin(fresh.fields.characterId),null);
});

test('inactive server bindings prevent deletion and shared card changes win over old account snapshots at save and launch',async t=>{
  const f=await fixture(t);t.after(()=>rm(f.directory,{recursive:true,force:true}));
  const cards=new CharacterCards(f.directory);
  const a=await f.setup.save({...input,name:'北',personality:'旧设定',skinPngBase64:skinPng().toString('base64')});
  const id=a.fields.characterId;
  const b=await f.setup.save({...input,address:'other.test:25565',name:'南'});
  const otherId=b.fields.characterId;
  await assert.rejects(f.setup.card({op:'delete',id}),/CHARACTER_IN_USE/);
  await f.setup.save({...input,address:'other.test:25565',characterId:id,name:'北风',personality:'新设定',
    skinPngBase64:skinPng(32).toString('base64'),skinModel:'slim'});
  await f.setup.card({op:'delete',id:otherId});
  const back=await f.setup.save({...a.fields,viewerEnabled:false});
  assert.equal(back.fields.name,'北风');assert.equal(back.fields.personality,'新设定');
  assert.equal(back.fields.skinModel,'slim');assert.deepEqual(cards.readSkin(id),skinPng(32));
  cards.update(id,{name:'北风改',personality:'最新设定',skinModel:'classic'});cards.setSkin(id,skinPng());
  cards.remember(id,{kind:'relationship',text:'已成为好友'});
  const g=await fixture(t,f.directory);
  assert.equal(g.setup.snapshot().fields.name,'北风改');assert.equal(g.setup.snapshot().fields.personality,'最新设定');
  assert.equal(g.setup.snapshot().skinPreview,'data:image/png;base64,'+skinPng().toString('base64'));
  g.setup.connect();assert.equal((await settled(g.setup)).phase,'enabled');
  const launch=g.launches[0];
  assert.equal(launch.name,'北风改');assert.equal(launch.minecraft.skinModel,'classic');
  assert.equal(launch.minecraft.localSkinEnabled,true);assert.equal(launch.minecraft.viewerPort,0);
  assert.deepEqual(await readFile(join(launch.dataDir,'body','minecraft-skin-bot.png')),skinPng());
  const persona=await readFile(launch.personaFile,'utf8');
  assert.match(persona,/最新设定/);assert.match(persona,/已成为好友/);assert.doesNotMatch(persona,/旧设定/);
});

test('missing linked cards fail closed, but an explicit new selection can recover without reusing the old identity',async t=>{
  const f=await fixture(t);t.after(()=>rm(f.directory,{recursive:true,force:true}));
  const before=await f.setup.save({...input,name:'旧角色'});
  const cards=new CharacterCards(f.directory);cards.remove(before.fields.characterId);
  await assert.rejects(f.setup.save(input),/角色卡不存在/);
  f.setup.connect();assert.equal((await settled(f.setup)).phase,'failed');assert.equal(f.launches.length,0);
  assert.deepEqual(cards.list(),[]);
  const fresh=await f.setup.save({...input,characterId:'new'});
  assert.notEqual(fresh.fields.characterId,before.fields.characterId);
  assert.equal((await f.read()).config.minecraft.memoryAgentId,'char:'+fresh.fields.characterId);
});

test('legacy accounts need an explicit new conversation to switch cards and keep the selected identity',async t=>{
  const f=await fixture(t);t.after(()=>rm(f.directory,{recursive:true,force:true}));
  await f.setup.save({...input,name:'从前',personality:'原角色'});
  const saved=await f.read();
  delete saved.config.characterId;delete saved.config.characterCardDir;saved.config.minecraft.memoryAgentId='legacy-id';
  await writeFile(join(f.directory,'quick-setup.json'),JSON.stringify(saved));
  await writeFile(join(saved.config.dataDir,'session-id.txt'),'old-conversation');
  const g=await fixture(t,f.directory);
  const {card}=await g.setup.card({op:'create',name:'现在',personality:'新角色'});
  for(const characterId of [card.id,'new'])await assert.rejects(g.setup.save({...input,characterId}),/更换角色卡/);
  await g.setup.save({...input,characterId:card.id,newSession:true});
  const {config}=await g.read();
  assert.ok(config.sessionKey);assert.equal(config.minecraft.memoryAgentId,'char:'+card.id);
  assert.equal(await readFile(join(config.dataDir,'session-id.txt'),'utf8'),'old-conversation');
});

test('a Microsoft account identifier is never used as the default public name in a new card',async t=>{
  const f=await fixture(t);t.after(()=>rm(f.directory,{recursive:true,force:true}));
  const username='fixture@invalid.test';
  const {fields}=await f.setup.save({...input,auth:'microsoft',username});
  assert.notEqual(fields.name,username);
  const {config}=await f.read();
  assert.ok(!(await readFile(config.personaFile,'utf8')).includes(username));
  assert.ok(!JSON.stringify((await f.setup.card({op:'export',id:fields.characterId})).export).includes(username));
});

test('a legacy Microsoft default name is private on the first card export before reconnect or save',async t=>{
  const f=await fixture(t);t.after(()=>rm(f.directory,{recursive:true,force:true}));
  const username='legacy-login@invalid.test';
  await f.setup.save({...input,auth:'microsoft',username});
  const legacy=await f.read(),id=legacy.config.characterId;
  await f.setup.close();
  // rc.36 used the account identifier for all three names when the display name was blank.
  legacy.fields.name=legacy.config.name=username;
  const cards=new CharacterCards(f.directory);
  // Seed the old file directly so current write-time validation cannot mask a read-time leak.
  const cardPath=join(cards.dir(id),'card.json');
  const oldCard=JSON.parse(await readFile(cardPath,'utf8'));
  await writeFile(cardPath,JSON.stringify({...oldCard,name:username}));
  await writeFile(join(f.directory,'quick-setup.json'),JSON.stringify(legacy));

  const restored=await fixture(t,f.directory);
  const {fields,characters}=restored.setup.snapshot();
  assert.equal(fields.username,username);
  assert.equal(fields.characterId,id);
  const exported=(await restored.setup.card({op:'export',id})).export;
  assert.ok(!JSON.stringify(exported).includes(username),'exported JSON includes the Microsoft login');
  // The browser uses the name in the picker for the downloaded filename.
  assert.notEqual(characters.find(card=>card.id===id).name,username);
  assert.notEqual(fields.name,username);
  assert.equal(cards.read(id).memoryAgentId,legacy.config.minecraft.memoryAgentId);
  assert.equal(restored.launches.length,0);
});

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
  await f.setup.save({...input,skinPngBase64:skinPng().toString('base64')});
  const saved=await f.read();
  delete saved.config.characterId;delete saved.config.characterCardDir;saved.config.minecraft.memoryAgentId='legacy-memory-id';
  await writeFile(join(f.directory,'quick-setup.json'),JSON.stringify(saved));
  await rm(join(f.directory,'characters'),{recursive:true,force:true});
  await f.setup.close();
  const g=await fixture(t,f.directory);
  assert.equal(g.setup.snapshot().fields.characterId,'');
  g.setup.connect();assert.equal((await settled(g.setup)).phase,'enabled');
  const migrated=(await g.read()).config;
  assert.ok(migrated.characterId);assert.equal(migrated.minecraft.memoryAgentId,'legacy-memory-id');
  assert.equal(new CharacterCards(g.directory).read(migrated.characterId).memoryAgentId,'legacy-memory-id');
  assert.deepEqual(new CharacterCards(g.directory).readSkin(migrated.characterId),skinPng());
  assert.equal(g.launches.at(-1).characterId,migrated.characterId);
  await g.setup.stop();
  new CharacterCards(g.directory).remember(migrated.characterId,{kind:'plan',text:'约定去下界'});
  await g.setup.configure({...input,useLocalSkin:false});await settled(g.setup);
  assert.equal(g.launches.at(-1).minecraft.localSkinEnabled,false);
  assert.equal(g.setup.snapshot().fields.hasStoredSkin,true);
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
