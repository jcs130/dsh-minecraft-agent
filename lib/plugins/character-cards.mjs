/** Host-owned character cards: persona, skin and cross-session memory that outlive
 * plugin upgrades, session resets and server/account changes. Game-world facts
 * (coordinates, bases, ores) stay in the per-server agent-mc-world notebook. */
import {mkdirSync,readFileSync,writeFileSync,renameSync,unlinkSync,existsSync,readdirSync,rmSync,copyFileSync} from 'node:fs';
import {join,resolve,dirname} from 'node:path';
import {randomUUID} from 'node:crypto';
import {inflateSync} from 'node:zlib';

export const CARD_SCHEMA='dsh-mc-character-card/v1';
export const EXPORT_SCHEMA='dsh-mc-character-card-export/v1';
export const MEMORY_SCHEMA='dsh-mc-character-memory/v1';
export const MEMORY_KINDS=['relationship','preference','event','plan','lore'];
const ID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const LIMITS={name:80,personality:12000,backstory:12000,initialMemory:6000,entry:600,entries:200};
const PRESETS=['custom','naruto','kirito','edward'];

export function charactersDirectory(setupDir){return join(setupDir,'characters');}
export function isCardId(value){return typeof value==='string'&&ID.test(value);}

/** A card is used only when the saved config points at its own canonical directory. */
export function boundCharacterCard(config){
  if(!isCardId(config?.characterId)||typeof config.characterCardDir!=='string')return null;
  const cardDir=resolve(config.characterCardDir);
  const cards=new CharacterCards(dirname(dirname(cardDir)));
  if(resolve(cards.dir(config.characterId))!==cardDir||!cards.read(config.characterId))return null;
  return {cards,id:config.characterId};
}

/** Remove control characters (keeping newlines/tabs) and cap the length. */
export function cleanText(value,max){
  if(value===undefined||value===null)return '';
  if(typeof value!=='string')value=String(value);
  return value.replace(/\r\n?/g,'\n').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g,'').trim().slice(0,max);
}
function cleanName(value){
  // Older Microsoft profiles and their copies could carry an email as a public card name.
  const name=cleanText(value,LIMITS.name).replace(/\s+/g,' ');
  return name.replace(/^[^\s@]+@[^\s@]+\.[^\s@]+(?= |$)/,'Minecraft Agent');
}
function atomicJson(file,value){
  const tmp=file+'.'+randomUUID()+'.tmp';
  try{writeFileSync(tmp,JSON.stringify(value,null,2)+'\n',{mode:0o600,flag:'wx'});renameSync(tmp,file);}
  finally{try{unlinkSync(tmp);}catch{}}
}
function readJson(file){try{return JSON.parse(readFileSync(file,'utf8'));}catch{return null;}}

function normalizeCard(raw){
  if(raw?.schema!==CARD_SCHEMA||!isCardId(raw.id))return null;
  const memoryAgentId=typeof raw.memoryAgentId==='string'&&raw.memoryAgentId.trim()&&raw.memoryAgentId.length<=160
    &&!/[\x00-\x1f\x7f]/.test(raw.memoryAgentId)?raw.memoryAgentId:'char:'+raw.id;
  return {schema:CARD_SCHEMA,id:raw.id,name:cleanName(raw.name),
    personaPreset:PRESETS.includes(raw.personaPreset)?raw.personaPreset:'custom',
    personality:cleanText(raw.personality,LIMITS.personality),backstory:cleanText(raw.backstory,LIMITS.backstory),
    initialMemory:cleanText(raw.initialMemory,LIMITS.initialMemory),skinModel:raw.skinModel==='slim'?'slim':'classic',
    memoryAgentId,createdAt:typeof raw.createdAt==='string'?raw.createdAt:new Date(0).toISOString(),
    updatedAt:typeof raw.updatedAt==='string'?raw.updatedAt:new Date(0).toISOString(),
    ...(typeof raw.source==='string'?{source:cleanText(raw.source,120)}:{})};
}

function normalizeEntry(raw){
  if(!raw||typeof raw!=='object'||!isCardId(raw.id))return null;
  const text=cleanText(raw.text,LIMITS.entry);if(!text)return null;
  return {id:raw.id,kind:MEMORY_KINDS.includes(raw.kind)?raw.kind:'event',text,
    at:typeof raw.at==='string'?raw.at:new Date(0).toISOString(),
    ...(raw.source&&typeof raw.source==='object'?{source:{kind:cleanText(raw.source.kind,40)||'unknown',
      ...(raw.source.reference?{reference:cleanText(raw.source.reference,200)}:{})}}:{})};
}

export class CharacterCards {
  constructor(setupDir){this.root=charactersDirectory(setupDir);}
  dir(id){if(!isCardId(id))throw Error('INVALID_CHARACTER');return join(this.root,id);}
  read(id){
    if(!isCardId(id))return null;
    const card=normalizeCard(readJson(join(this.dir(id),'card.json')));
    return card?.id===id?card:null;
  }
  list(){
    if(!existsSync(this.root))return [];
    return readdirSync(this.root,{withFileTypes:true}).filter(e=>e.isDirectory()&&isCardId(e.name))
      .map(e=>this.read(e.name)).filter(Boolean)
      .map(card=>({...card,memoryCount:this.memory(card.id).entries.length,hasSkin:existsSync(this.skinPath(card.id))}))
      .sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)).slice(0,100);
  }
  save(card){
    const value=normalizeCard({...card,schema:CARD_SCHEMA,updatedAt:new Date().toISOString()});
    if(!value)throw Error('INVALID_CHARACTER');
    mkdirSync(this.dir(value.id),{recursive:true,mode:0o700});
    atomicJson(join(this.dir(value.id),'card.json'),value);return value;
  }
  create(persona={},{memoryAgentId,source}={}){
    const id=randomUUID(),now=new Date().toISOString();
    return this.save({...persona,schema:CARD_SCHEMA,id,createdAt:now,memoryAgentId:memoryAgentId??'char:'+id,...(source?{source}:{})});
  }
  update(id,patch){
    const card=this.read(id);if(!card)throw Error('INVALID_CHARACTER');
    const allowed=['name','personaPreset','personality','backstory','initialMemory','skinModel'];
    return this.save({...card,...Object.fromEntries(Object.entries(patch??{}).filter(([k,v])=>allowed.includes(k)&&v!==undefined))});
  }
  duplicate(id){
    const card=this.read(id);if(!card)throw Error('INVALID_CHARACTER');
    const copy=this.create({...card,name:cleanName((card.name||'角色')+' 副本')},{source:'duplicate:'+id});
    const memory=this.memory(id);
    if(memory.entries.length)this.writeMemory(copy.id,memory.entries.map(e=>({...e,id:randomUUID()})));
    if(existsSync(this.skinPath(id)))copyFileSync(this.skinPath(id),this.skinPath(copy.id));
    return copy;
  }
  remove(id){if(!this.read(id))throw Error('INVALID_CHARACTER');rmSync(this.dir(id),{recursive:true,force:true});}
  skinPath(id){return join(this.dir(id),'skin.png');}
  readSkin(id){try{const bytes=readFileSync(this.skinPath(id));return isSkinPng(bytes)?bytes:null;}catch{return null;}}
  setSkin(id,bytes){if(!this.read(id))throw Error('INVALID_CHARACTER');writeFileSync(this.skinPath(id),bytes,{mode:0o600});}

  memory(id){
    const raw=isCardId(id)?readJson(join(this.dir(id),'memory.json')):null;
    const entries=(raw?.schema===MEMORY_SCHEMA&&Array.isArray(raw.entries)?raw.entries:[]).map(normalizeEntry).filter(Boolean);
    return {schema:MEMORY_SCHEMA,entries};
  }
  writeMemory(id,entries){
    mkdirSync(this.dir(id),{recursive:true,mode:0o700});
    atomicJson(join(this.dir(id),'memory.json'),{schema:MEMORY_SCHEMA,entries:entries.slice(-LIMITS.entries)});
  }
  /** Remember one durable fact. Identical text is refreshed instead of duplicated. */
  remember(id,{kind='event',text,source}={}){
    if(!this.read(id))throw Error('INVALID_CHARACTER');
    const clean=cleanText(text,LIMITS.entry);if(!clean)throw Error('INVALID_MEMORY');
    if(!MEMORY_KINDS.includes(kind))throw Error('INVALID_MEMORY');
    const entries=this.memory(id).entries.filter(e=>e.text!==clean);
    const entry=normalizeEntry({id:randomUUID(),kind,text:clean,at:new Date().toISOString(),source});
    this.writeMemory(id,[...entries,entry]);return entry;
  }
  forget(id,entryId){
    const entries=this.memory(id).entries;const next=entries.filter(e=>e.id!==entryId);
    if(next.length===entries.length)return false;this.writeMemory(id,next);return true;
  }
  /** Newest-first prompt rendering, grouped by kind and bounded for prompt cost. */
  renderMemory(id,maxChars=4000){
    const labels={relationship:'人物与关系',preference:'偏好与习惯',plan:'长期计划与约定',event:'重要经历',lore:'设定资料'};
    const entries=[...this.memory(id).entries].reverse();let used=0;const groups=new Map();
    for(const e of entries){const line=`- ${e.text}`;if(used+line.length>maxChars)break;used+=line.length+1;
      if(!groups.has(e.kind))groups.set(e.kind,[]);groups.get(e.kind).push(line);}
    return MEMORY_KINDS.filter(k=>groups.has(k)).map(k=>`${labels[k]}：\n${groups.get(k).join('\n')}`).join('\n\n');
  }

  export(id){
    const card=this.read(id);if(!card)throw Error('INVALID_CHARACTER');
    const skin=this.readSkin(id);
    // Local provenance may contain the source card ID and DSH session references.
    const {id:_id,memoryAgentId:_m,schema:_s,source:_source,...portable}=card;
    return {schema:EXPORT_SCHEMA,exportedAt:new Date().toISOString(),card:portable,
      memory:this.memory(id).entries.map(({kind,text,at,source})=>({kind,text,at,...(source?{source:{kind:source.kind}}:{})})),
      ...(skin?{skinPngBase64:skin.toString('base64')}:{})};
  }
  /** Import a DSH export, a SillyTavern V1/V2/V3 card (JSON or PNG) and create a new card. */
  import(input){
    const parsed=parseExternalCard(input);
    const card=this.create(parsed.card,{source:parsed.source});
    if(parsed.memory.length)this.writeMemory(card.id,parsed.memory.filter(m=>m&&typeof m==='object').map(m=>normalizeEntry({...m,id:randomUUID(),
      at:m.at??new Date().toISOString(),source:m.source??{kind:'import'}})).filter(Boolean));
    if(parsed.skin)this.setSkin(card.id,parsed.skin);
    return this.read(card.id);
  }
}

/** PNG tEXt/zTXt/iTXt reader for character card metadata (no image decoding). */
export function pngTextChunks(bytes){
  const sig=Buffer.from([137,80,78,71,13,10,26,10]);
  if(!Buffer.isBuffer(bytes)||bytes.length<8||!bytes.subarray(0,8).equals(sig))throw Error('INVALID_CHARACTER_FILE');
  const out={};let at=8;
  while(at+8<=bytes.length){
    const len=bytes.readUInt32BE(at),type=bytes.toString('latin1',at+4,at+8),start=at+8,end=start+len;
    if(end+4>bytes.length)break;
    const data=bytes.subarray(start,end);
    if(type==='tEXt'){const z=data.indexOf(0);if(z>0)out[data.toString('latin1',0,z)]=data.toString('latin1',z+1);}
    else if(type==='zTXt'){const z=data.indexOf(0);if(z>0)try{out[data.toString('latin1',0,z)]=inflateSync(data.subarray(z+2)).toString('latin1');}catch{}}
    else if(type==='iTXt'){const z=data.indexOf(0);if(z>0){const key=data.toString('latin1',0,z),compressed=data[z+1]===1;
      let p=z+3;p=data.indexOf(0,p)+1;p=data.indexOf(0,p)+1;
      if(p>0)try{out[key]=(compressed?inflateSync(data.subarray(p)):data.subarray(p)).toString('utf8');}catch{}}}
    if(type==='IEND')break;
    at=end+4;
  }
  return out;
}
export function isSkinPng(bytes){
  try{if(!bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))||bytes.toString('latin1',12,16)!=='IHDR')return false;
    const w=bytes.readUInt32BE(16),h=bytes.readUInt32BE(20);
    return w===64&&(h===64||h===32)&&bytes.length<=256*1024;}catch{return false;}
}
function decodeCardText(text){
  const trimmed=text.trim();
  if(trimmed.startsWith('{'))return JSON.parse(trimmed);
  return JSON.parse(Buffer.from(trimmed,'base64').toString('utf8'));
}

/** Map supported external formats to a DSH card without granting game authority. */
export function parseExternalCard(input){
  let value=input,skin=null;
  if(input&&typeof input==='object'&&typeof input.pngBase64==='string'){
    if(input.pngBase64.length>8*1024*1024)throw Error('INVALID_CHARACTER_FILE');
    const bytes=Buffer.from(input.pngBase64,'base64');const chunks=pngTextChunks(bytes);
    const text=chunks.ccv3??chunks.chara;if(!text)throw Error('INVALID_CHARACTER_FILE');
    try{value=decodeCardText(text);}catch{throw Error('INVALID_CHARACTER_FILE');}
    if(isSkinPng(bytes))skin=bytes;
  } else if(input&&typeof input==='object'&&typeof input.json==='string'){
    if(input.json.length>4*1024*1024)throw Error('INVALID_CHARACTER_FILE');
    try{value=JSON.parse(input.json);}catch{throw Error('INVALID_CHARACTER_FILE');}
  }
  if(!value||typeof value!=='object'||Array.isArray(value))throw Error('INVALID_CHARACTER_FILE');
  if(value.schema===EXPORT_SCHEMA&&value.card&&typeof value.card==='object'){
    let skinBytes=null;
    if(typeof value.skinPngBase64==='string'&&value.skinPngBase64.length<=350000){const b=Buffer.from(value.skinPngBase64,'base64');if(isSkinPng(b))skinBytes=b;}
    return {source:'dsh-export',card:{...value.card,name:cleanName(value.card.name)},
      memory:(Array.isArray(value.memory)?value.memory:[]).slice(-LIMITS.entries),skin:skinBytes};
  }
  const st=value.spec==='chara_card_v2'||value.spec==='chara_card_v3'?value.data:value;
  if(!st||typeof st!=='object'||typeof st.name!=='string'||!(st.description||st.personality||st.scenario||st.first_mes))
    throw Error('INVALID_CHARACTER_FILE');
  const name=cleanName(st.name)||'导入角色';
  const fill=text=>cleanText(text,LIMITS.personality*2).replace(/\{\{char\}\}|<BOT>/gi,name).replace(/\{\{user\}\}|<USER>/gi,'主人');
  const style=[st.mes_example&&`说话示例：\n${fill(st.mes_example).slice(0,1500)}`,st.first_mes&&`开场白示例：${fill(st.first_mes).slice(0,800)}`].filter(Boolean).join('\n\n');
  const personality=cleanText([fill(st.description),st.personality&&`性格：${fill(st.personality)}`,style].filter(Boolean).join('\n\n'),LIMITS.personality);
  const lore=Array.isArray(st.character_book?.entries)?st.character_book.entries:[];
  const memory=lore.filter(e=>e&&e.enabled!==false&&typeof e.content==='string'&&e.content.trim()).slice(0,50)
    .map(e=>({kind:'lore',text:cleanText(fill(e.content),LIMITS.entry),source:{kind:'sillytavern-lore'}}));
  const extension=st.extensions?.dsh_mc&&typeof st.extensions.dsh_mc==='object'?st.extensions.dsh_mc:{};
  return {source:value.spec?`sillytavern-${value.spec}`:'sillytavern-v1',skin,memory,card:{name,personaPreset:'custom',personality,
    backstory:cleanText(fill(st.scenario),LIMITS.backstory),initialMemory:cleanText(extension.initialMemory,LIMITS.initialMemory),
    skinModel:extension.skinModel==='slim'?'slim':'classic'}};
}
