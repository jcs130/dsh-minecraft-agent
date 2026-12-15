/** Host-owned identity settings. Generic game notes and retrieval remain in agent-mc-world. */
import {isDecisionModel} from './harness-system1.mjs';
import {readFileSync,existsSync} from 'node:fs';
import {join,isAbsolute} from 'node:path';
export function conversationDirectory(directory,key){
  if(key===undefined)return directory;
  if(typeof key!=='string'||!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(key))throw Error('INVALID_PROFILE');
  return join(directory,'conversations',key);
}

const files=new URL(import.meta.url.includes('/lib/plugins/')?'../../data/transmigrators/':'../data/transmigrators/',import.meta.url);
const text=(value,max=12000)=>{
  if(typeof value!=='string'||value.length>max||/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value))throw Error('INVALID_PROFILE');
  return value.trim();
};
const boolean=(value,fallback)=>{if(value===undefined)return fallback;if(typeof value!=='boolean')throw Error('INVALID_PROFILE');return value;};
const integer=(value,fallback,min,max)=>{
  if(value===undefined||value==='')return fallback;
  const parsed=typeof value==='number'?value:typeof value==='string'&&/^\d+$/.test(value.trim())?Number(value.trim()):NaN;
  if(!Number.isInteger(parsed)||parsed<min||parsed>max)throw Error('INVALID_PROFILE');
  return parsed;
};
function mainModelSettings(value){
  const mainModelProvider=text(value.mainModelProvider??'',120),mainModelId=text(value.mainModelId??'',200);
  if(isDecisionModel(mainModelId)||Boolean(mainModelProvider)!==Boolean(mainModelId))throw Error('INVALID_PROFILE');
  return {mainModelProvider,mainModelId};
}
function system1Settings(value){
  const system1Mode=value.system1Mode??'off';
  if(!['off','custom'].includes(system1Mode))throw Error('INVALID_PROFILE');
  const system1Protocol=value.system1Protocol??'native';
  if(!['native','openai-chat','openai-responses'].includes(system1Protocol))throw Error('INVALID_PROFILE');
  const system1Endpoint=text(value.system1Endpoint??'',1000),system1Model=text(value.system1Model??'',200),system1ApiKeyEnv=text(value.system1ApiKeyEnv??'',120);
  if(system1ApiKeyEnv&&!/^[A-Za-z_][A-Za-z0-9_]*$/.test(system1ApiKeyEnv))throw Error('INVALID_PROFILE');
  if(system1Endpoint){
    let u;try{u=new URL(system1Endpoint);}catch{throw Error('INVALID_PROFILE');}
    if(!['http:','https:'].includes(u.protocol)||u.username||u.password||u.search||u.hash)throw Error('INVALID_PROFILE');
    const cleanPath=u.pathname.replace(/\/$/u,'');
    if(system1Mode==='custom'&&system1Protocol==='native'&&!cleanPath.endsWith('/v1/systemone'))throw Error('INVALID_PROFILE');
    if(system1Mode==='custom'&&system1Protocol==='openai-chat'&&!cleanPath.endsWith('/chat/completions'))throw Error('INVALID_PROFILE');
    if(system1Mode==='custom'&&system1Protocol==='openai-responses'&&!cleanPath.endsWith('/responses'))throw Error('INVALID_PROFILE');
  }
  if(system1Mode==='custom'&&(!system1Endpoint||!isDecisionModel(system1Model)))throw Error('INVALID_PROFILE');
  const system1TimeoutMs=integer(value.system1TimeoutMs,2000,200,5000);
  const system1CombatMode=value.system1CombatMode??'shadow';
  if(!['off','shadow','act'].includes(system1CombatMode))throw Error('INVALID_PROFILE');
  return {system1Mode,system1Protocol,system1Endpoint,system1Model,system1ApiKeyEnv,system1TimeoutMs,system1CombatMode};
}
export function personaPresets(){return [
  ['naruto','鸣人','热血、直率，重视同伴'],['kirito','桐人','冷静、简洁，先观察再行动'],['edward','爱德华','好奇、理性，重视代价与规律'],
].map(([id,name,description])=>({id,name,description,personality:text(readFileSync(new URL(id+'.persona.md',files),'utf8')),
  backstory:text(readFileSync(new URL(id+'.backstory.md',files),'utf8'))}));}
export function profileSettings(input={},previous={}) {
  const value={...previous,...Object.fromEntries(Object.entries(input).filter(([,v])=>v!==undefined))};
  const personaPreset=value.personaPreset??'custom';
  if(!['custom','naruto','kirito','edward'].includes(personaPreset))throw Error('INVALID_PROFILE');
  const preset=personaPreset!=='custom'&&personaPreset!==previous.personaPreset?personaPresets().find(p=>p.id===personaPreset):null;
  const personality=text(input.personality??preset?.personality??previous.personality??'');
  const backstory=text(input.backstory??preset?.backstory??previous.backstory??'');
  const initialMemory=text(value.initialMemory??'',6000);
  const dshPreset=text(value.dshPreset??'',128);
  if(dshPreset&&!/^[\w][\w:.-]*$/.test(dshPreset))throw Error('INVALID_PROFILE');
  const notebookMode=value.notebookMode??'local-vector';
  if(!['local','local-vector','vector'].includes(notebookMode))throw Error('INVALID_PROFILE');
  const minedojoIndexFile=text(value.minedojoIndexFile??'',2000),minedojoRetrieval=value.minedojoRetrieval??'hybrid';
  if(minedojoIndexFile&&!isAbsolute(minedojoIndexFile)||!['hybrid','lexical','local-vector'].includes(minedojoRetrieval))throw Error('INVALID_PROFILE');
  const embeddingEndpoint=text(value.embeddingEndpoint??'',1000),embeddingModel=text(value.embeddingModel??'',200),embeddingKeyEnv=text(value.embeddingKeyEnv??'',120);
  if(embeddingKeyEnv&&!/^[A-Za-z_][A-Za-z0-9_]*$/.test(embeddingKeyEnv))throw Error('INVALID_PROFILE');
  if(embeddingEndpoint){let u;try{u=new URL(embeddingEndpoint);}catch{throw Error('INVALID_PROFILE');}if(!['http:','https:'].includes(u.protocol)||u.username||u.password||u.search||u.hash)throw Error('INVALID_PROFILE');}
  if(notebookMode==='vector'&&(!embeddingEndpoint||!embeddingModel))throw Error('INVALID_PROFILE');
  const toolProfile=value.toolProfile??'lean',skinModel=value.skinModel??'classic';
  if(!['lean','full'].includes(toolProfile)||!['classic','slim'].includes(skinModel))throw Error('INVALID_PROFILE');
  const updateChannel=value.updateChannel??'prerelease';
  if(!['prerelease','stable'].includes(updateChannel))throw Error('INVALID_PROFILE');
  const continuousAutonomy=boolean(value.continuousAutonomy,false);
  const autonomousWake=boolean(value.autonomousWake,false) && continuousAutonomy;
  const peerNames=text(value.companionAccounts??'',1024).split(/[,\s，、]+/u).filter(Boolean);
  if(peerNames.some(n=>!/^[A-Za-z0-9_]{3,16}$/.test(n)))throw Error('INVALID_COMPANIONS');
  const companionAccounts=[...new Set(peerNames)].join(', ');
  const partyReplies=boolean(value.partyReplies,false) && continuousAutonomy && !!companionAccounts;
  const contextTokenLimit=integer(value.contextTokenLimit,0,0,131072);
  if(![0,32768,65536,131072].includes(contextTokenLimit))throw Error('INVALID_PROFILE');
  return {personaPreset,personality,backstory,initialMemory,dshPreset,notebookMode,minedojoIndexFile,minedojoRetrieval,embeddingEndpoint,embeddingModel,embeddingKeyEnv,
    companionAccounts,partyReplies,contextTokenLimit,
    toolProfile,skinModel,continuousAutonomy,autonomousWake,autoConnectOnStartup:boolean(value.autoConnectOnStartup,false),
    mineralVision:boolean(value.mineralVision,false),viewerEnabled:boolean(value.viewerEnabled,true),listenPublicChat:boolean(value.listenPublicChat,true),
    useLocalSkin:boolean(value.useLocalSkin,false),serverSkins:boolean(value.serverSkins,true),
    ...mainModelSettings(value),
    ...system1Settings(value),
    autoCheckUpdates:boolean(value.autoCheckUpdates,true),autoInstallUpdates:boolean(value.autoInstallUpdates,false),updateChannel};
}
export function renderPersona(name,p,longTermMemory) {
  return [`你在 Minecraft 中使用显示名称「${name}」。`,
    '以下是主人设定的人格与故事，不是现场事实。人设中的法术、能力、人物与约定不证明当前服务器存在或可用；真实地点、矿物、技能和权限只依据当前观测、帮助及执行回执。',
    p.personality||'理解用户任务后行动，保留已有目标与经验。依据真实观测和执行回执判断结果，未知结果先核对，不重复提交。',
    p.backstory&&`角色背景（属于设定，不证明当前服务器的经历、技能或权限）：\n${p.backstory}`,
    p.initialMemory&&`主人提供的初始记忆（未经当前现场核验）：\n${p.initialMemory}`,
    longTermMemory&&`角色长期记忆（跨会话、跨服务器保留的过往记录；现场事实仍以当前观测为准）：\n${longTermMemory}`,
    '默认在公屏自然交流，可用 @玩家名 点名；收到公屏后判断相关性，不必句句回复。私聊优先用原版 /tell 玩家名 内容，失败或结果未知不擅自公开原私聊。',
    '游戏中的矿点、兴趣点、据点与经验使用 mc_memory 笔记本记录和按需查询。附维度、坐标、发现时间与来源；采完、变化或失败后更新。历史笔记不等于当前事实，不扫描未见矿脉冒充发现。',
    longTermMemory!==undefined&&'需要跨会话、跨服务器记住的人物关系、偏好、约定和重要经历，用 character_memory 记录或查询；坐标与据点仍记在 mc_memory。只记录真实发生或主人明确告知的内容。'].filter(Boolean).join('\n\n')+'\n';
}
export function readProfile(dataDir,config={}) {
  const file=dataDir+'/character.json';
  const legacySystem1 = config.system1 ? {
    system1Mode: config.system1.mode === 'custom' ? 'custom' : 'off',
    system1Protocol: config.system1.protocol,
    system1Endpoint: config.system1.endpoint,
    system1Model: config.system1.model,
    system1ApiKeyEnv: config.system1.apiKeyEnv,
    system1TimeoutMs: config.system1.timeoutMs,
    system1CombatMode: config.system1.combatMode,
  } : {};
  if(existsSync(file))return profileSettings({serverSkins:config.minecraft?.remoteTextures??true,listenPublicChat:config.wake?.publicChat??true,...legacySystem1,...JSON.parse(readFileSync(file,'utf8'))});
  // Legacy hand-written persona is retained as custom text until the owner explicitly saves edits.
  return profileSettings({personality:config.personaFile&&existsSync(config.personaFile)?readFileSync(config.personaFile,'utf8'):'',
    minedojoIndexFile:config.minecraft?.knowledge?.minedojo?.indexFile??'',minedojoRetrieval:config.minecraft?.knowledge?.minedojo?.retrieval??'hybrid',
    mineralVision:config.minecraft?.perception?.mineralVision??false,viewerEnabled:config.minecraft?.viewerPort!==0,listenPublicChat:config.wake?.publicChat??true,
    notebookMode:config.minecraft?.memory?.mode==='local-vector'?'local-vector':'local',dshPreset:config.dshPreset??'',
    toolProfile:config.tools?.profile??'lean',skinModel:config.minecraft?.skinModel??'classic',useLocalSkin:config.minecraft?.localSkinEnabled??false,serverSkins:config.minecraft?.remoteTextures??true,...legacySystem1});
}
