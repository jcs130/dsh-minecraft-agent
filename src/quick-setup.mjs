/** Profile-local first-run setup. No model inference, session creation or game connection on install. */
import {mkdir,readFile,writeFile,rename,unlink} from 'node:fs/promises';
import {join,resolve,isAbsolute,basename} from 'node:path';
import {existsSync,readFileSync,readdirSync} from 'node:fs';
import {createHash,randomUUID} from 'node:crypto';
import {createServer} from 'node:net';
import {clientRequestSchema} from '@deepseek-ai/dsh-client-connection';
import {connectionPreference} from './harness-panel.mjs';
import {selectPack,playConfig} from './play-defaults.mjs';
import {personaPresets,profileSettings,readProfile,renderPersona,conversationDirectory} from './profile-settings.mjs';
import {CharacterCards,isCardId,isSkinPng,MEMORY_KINDS} from './character-cards.mjs';

const field=(value,label,max=200)=>{
  if(typeof value!=='string'||!value.trim()||value.length>max||/[\x00-\x1f\x7f]/.test(value))throw Error(label);
  return value.trim();
};
function gameVersion(value) {
  const version = field(value ?? 'auto', 'INVALID_VERSION', 32);
  if (version !== 'auto' && !/^\d{1,3}\.\d{1,3}(?:\.\d{1,3})?$/.test(version)) throw Error('INVALID_VERSION');
  return version;
}
export function setupFields(input,parseAddress) {
  let parsed;try{parsed=parseAddress(field(input?.address,'INVALID_ADDRESS',300));}catch{throw Error('INVALID_ADDRESS');}
  const {host,port}=parsed;
  const auth=input.auth??'offline';if(!['offline','microsoft'].includes(auth))throw Error('INVALID_AUTH');
  const username=field(input.username,'INVALID_USERNAME',254);
  if(auth==='offline'&&!/^[A-Za-z0-9_]{1,16}$/.test(username))throw Error('INVALID_USERNAME');
  const version=gameVersion(input.version);
  if(input.name!=null&&typeof input.name!=='string')throw Error('INVALID_NAME');
  const loginAsName=auth==='microsoft'&&input.name?.trim().toLowerCase()===username.toLowerCase();
  const name=!loginAsName&&input.name?.trim()?field(input.name,'INVALID_NAME',80):auth==='offline'?username:'Minecraft Agent';
  if(input.goal!=null&&typeof input.goal!=='string')throw Error('INVALID_GOAL');
  const goal=input.goal?.trim()??'';
  if(goal.length>3000||/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(goal))throw Error('INVALID_GOAL');
  const password=input.loginPassword;
  if(password!==undefined&&(typeof password!=='string'||password.length>128||/\s/.test(password)))throw Error('INVALID_LOGIN_PASSWORD');
  return {host,port,auth,username,version,name,goal,...password?{loginPassword:password}:{}};
}
export async function freePort() {
  const server=createServer();
  await new Promise((done,fail)=>{server.once('error',fail);server.listen(0,'127.0.0.1',done);});
  const port=server.address().port;await new Promise((done,fail)=>server.close(e=>e?fail(e):done()));return port;
}
async function atomicJson(file,value) {
  const tmp=file+'.'+randomUUID()+'.tmp';
  try{await writeFile(tmp,JSON.stringify(value,null,2)+'\n',{mode:0o600,flag:'wx'});await rename(tmp,file);}
  finally{await unlink(tmp).catch(()=>{});}
}
const messages={INVALID_ADDRESS:'请填写有效的服务器地址，例如 mc.example.com:25565。',INVALID_USERNAME:'离线角色名需为 1–16 位字母、数字或下划线；正版账号请填账号标识。',
  UPDATE_BUSY:'正在检查或安装插件更新，请稍后重试。',UPDATE_RESTART:'插件已安装，请完全退出并重启 DSH 后再连接游戏。',
  INVALID_COMPANIONS:'请用逗号分隔游戏账号，每个名字用 3 到 16 位字母、数字或下划线。',
  INVALID_PROFILE:'角色或偏好配置无效；请检查长度、开关、预设及向量服务配置。',INVALID_SKIN:'皮肤须为可解码的 64×64 或 64×32 PNG，最大 256 KiB。',
  INVALID_SESSION_SELECTION:'这个服务器和账号的会话指向无法读取，原会话与笔记已保留。',
  MANAGED_GOALS_UNAVAILABLE:'开启托管任务需安装包含托管核心的插件包，也可关闭托管任务后连接。',
  DRIVER_CONFLICT:'托管派工仅适用于普通服的手动或自定义任务。请关闭托管派工再使用自主游玩或千灯纪资料包。',
  GOAL_REQUIRED:'请填写自定义目标，或选择自动游玩或手动模式。',
  PRESET_UNAVAILABLE:'所选 DSH 能力预设当前不可用，请先在 DSH 插件设置中准备好。',
  PRESET_SESSION_LOCKED:'原会话已建立。更换能力预设时请勾选新建会话；原会话与游戏笔记会保留，不重放旧任务。',
  INVALID_AUTH:'请选择离线身份或微软正版。',INVALID_VERSION:'请填写实际 Java 协议版本，或选择 auto。',INVALID_NAME:'显示名称过长或含无效字符。',INVALID_GOAL:'首次任务过长或含无效字符。',
  INVALID_LOGIN_PASSWORD:'服务器登录密码不能含空白，最长 128 字符。',MODEL_NOT_CONFIGURED:'请先在 DSH 中选择可用的默认模型；插件沿用该配置，无需另填 API Key。',
  STOP_UNCONFIRMED:'未确认角色已停止。请重新检查状态，确认结束后才能再次启动。',
  SETUP_BUSY:'请等待当前操作完成。若正在游玩，请点击“结束游戏”停止角色后再修改配置或安装更新。',SETUP_UNAVAILABLE:'当前宿主没有提供独立 profile 目录，请使用现有高级配置方式。',SAVE_FAILED:'配置未能保存；请检查输入及本机目录权限。',
  INVALID_CHARACTER:'角色卡不存在或已损坏；其他角色卡和会话未受影响。',INVALID_CHARACTER_FILE:'无法识别该角色卡文件；支持本插件导出的 JSON 和 SillyTavern V1/V2/V3 的 JSON 或 PNG。',
  CHARACTER_SESSION_LOCKED:'当前账号已有会话。更换角色卡时请勾选新建会话；原会话、旧角色卡与服务器笔记都会保留。',
  CHARACTER_IN_USE:'该角色卡仍绑定在某个服务器账号上，请先为对应账号切换角色卡再删除。',INVALID_MEMORY:'记忆内容为空或类型无效。',
  SESSION_IN_USE:'原会话正被 DSH 其他窗口占用，无法重新挂载 Minecraft。请关闭左侧该会话标签页后重试，或勾选「新建会话」后连接（角色卡、长期记忆与服务器笔记均会保留）。'};
function formatStartError(err, directory) {
  const raw = String(err?.message ?? '').trim();
  if (!raw || /authorization|bearer|secret|password|token|api[-_]?key/i.test(raw)) {
    return '连接或会话未能启动。原身份与数据已保留，可重试；未确认真实游戏就绪。';
  }
  const clean = (directory ? raw.split(directory).join('[dir]') : raw).replace(/\s+/g, ' ').slice(0, 140);
  return `连接或会话未能启动（${clean}）。原身份与数据已保留，可重试；未确认真实游戏就绪。`;
}
function cancellable(promise,signal) {
  if(signal.aborted)return Promise.reject(signal.reason);
  return new Promise((done,fail)=>{
    const abort=()=>fail(signal.reason);signal.addEventListener('abort',abort,{once:true});
    Promise.resolve(promise).then(done,fail).finally(()=>signal.removeEventListener('abort',abort));
  });
}

function accountDirectory(directory,fields){
  const key=createHash('sha256').update(JSON.stringify([fields.host.toLowerCase(),fields.port,fields.auth,fields.username])).digest('hex').slice(0,24);
  return join(directory,'agents',key);
}
const selectionSchema = 'dsh-mc-session-selection/v1';
const selectionFile = dataDir => join(dataDir, 'session-selection.json');

function selectedConversation(config, fallbackName) {
  return {
    schema: selectionSchema,
    identity: basename(config.dataDir),
    sessionKey: config.sessionKey ?? null,
    managedGoals: config.managedGoals === true,
    ...(config.autonomy?.partyAssist===false?{partyAssist:false}:{}),
    ...(config.autonomy?.readJournalOnResume===false?{readJournalOnResume:false}:{}),
    serverMode: config.serverMode ?? config.serverPack ?? 'none',
    goalMode: config.goalMode ?? (config.goal ? 'custom' : 'manual'),
    ...(config.goalMode !== 'server' && config.goal ? {goal:config.goal}:{}),
    dshPreset: config.dshPreset ?? '',
    memoryAgentId: config.minecraft.memoryAgentId ?? config.name ?? fallbackName,
    hasLoginPassword: config.minecraft.loginConfigFile !== undefined,
    name: config.name ?? fallbackName,
    version: config.minecraft.version,
    ...(isCardId(config.characterId) ? { characterId: config.characterId } : {}),
  };
}

async function readConversationSelection(dataDir) {
  try {
    const value = JSON.parse(await readFile(selectionFile(dataDir), 'utf8'));
    if (value?.schema !== selectionSchema || value.identity !== basename(dataDir)
      || (value.sessionKey !== null && typeof value.sessionKey !== 'string')
      || (value.managedGoals !== undefined && typeof value.managedGoals !== 'boolean')
      || typeof value.dshPreset !== 'string' || typeof value.hasLoginPassword !== 'boolean'
      || (value.characterId !== undefined && !isCardId(value.characterId))) {
      throw Error('INVALID_SESSION_SELECTION');
    }
    conversationDirectory(dataDir, value.sessionKey ?? undefined);
    if (profileSettings({ dshPreset: value.dshPreset }).dshPreset !== value.dshPreset
      || typeof value.version !== 'string' || gameVersion(value.version) !== value.version) {
      throw Error('INVALID_SESSION_SELECTION');
    }
    field(value.memoryAgentId, 'INVALID_SESSION_SELECTION', 160);
    field(value.name, 'INVALID_SESSION_SELECTION', 254);
    return value;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw Error('INVALID_SESSION_SELECTION', { cause: error });
  }
}

// Only inactive accounts need a selection file. For the active one that file may
// predate a card switch, so use the live binding and the authoritative setup file.
function assertCardUnused(directory,file,saved,id){
  if(saved?.config.characterId===id)throw Error('CHARACTER_IN_USE');
  let active;
  try{active=JSON.parse(readFileSync(file,'utf8')).config;}
  catch(e){if(e.code!=='ENOENT')throw Error('INVALID_SESSION_SELECTION');}
  if(active?.characterId===id)throw Error('CHARACTER_IN_USE');
  const root=join(directory,'agents');
  if(!existsSync(root))return;
  for(const entry of readdirSync(root,{withFileTypes:true})){
    if(!entry.isDirectory()||!/^[0-9a-f]{24}$/.test(entry.name))continue;
    const dataDir=join(root,entry.name);
    if(dataDir===active?.dataDir)continue;
    let pointer;
    try{pointer=JSON.parse(readFileSync(selectionFile(dataDir),'utf8'));}
    catch(e){if(e.code==='ENOENT')continue;throw Error('INVALID_SESSION_SELECTION');}
    if(pointer?.characterId===id)throw Error('CHARACTER_IN_USE');
  }
}

/** Validate this first-run format, not arbitrary advanced Agent configuration. */
function readSaved(value,directory,parseAddress){
  if(!['dsh-mc-quick-setup/v1','dsh-mc-quick-setup/v2'].includes(value?.schema)||!value.fields||!value.config)throw Error('INVALID_SAVED');
  const fields=setupFields(value.fields,parseAddress),config=value.config,mc=config.minecraft,dataDir=accountDirectory(directory,fields);
  conversationDirectory(dataDir,config.sessionKey);
  const pack=selectPack(config.serverMode??'none',fields.host,fields.port);
  if(typeof config.enabled!=='boolean'||config.dataDir!==dataDir||config.personaFile!==join(dataDir,'persona.md')||config.serverPack!==pack
    ||(config.goalMode!==undefined&&!['server','custom','manual'].includes(config.goalMode))
    ||(config.managedGoals&&(pack!=='none'||config.goalMode==='server'))
    ||(config.managedGoals!==undefined&&typeof config.managedGoals!=='boolean')
    ||!mc||mc.enabled!==true||mc.host!==fields.host||mc.port!==fields.port||mc.auth!==fields.auth||mc.username!==fields.username||mc.version!==fields.version
    ||(mc.loginConfigFile!==undefined&&mc.loginConfigFile!==join(dataDir,'server-login.json'))
    ||(config.characterId!==undefined&&(!isCardId(config.characterId)||config.characterCardDir!==join(directory,'characters',config.characterId))))throw Error('INVALID_SAVED');
  if(fields.auth==='microsoft'){
    // Older setup forms used the private login identifier as the default display name.
    for(const entry of [value.fields,config]){
      if(entry.name?.toLowerCase()===fields.username.toLowerCase())entry.name='Minecraft Agent';
    }
  }
  return value;
}

/** Only an HTTPS or loopback-HTTP /embeddings URL is accepted by the core's unified retrieval. */
export function retrievalEmbeddingsFor(p){
  if(p.notebookMode!=='vector'||!p.embeddingEndpoint||!p.embeddingModel)return undefined;
  try{
    const u=new URL(p.embeddingEndpoint);
    const loopback=u.protocol==='http:'&&['127.0.0.1','localhost','[::1]'].includes(u.hostname);
    if(!(u.protocol==='https:'||loopback)||!u.pathname.endsWith('/embeddings')||u.username||u.password||u.search||u.hash)return undefined;
    if(!/^[a-z0-9_./:-]{1,128}$/i.test(p.embeddingModel))return undefined;
    return {endpoint:p.embeddingEndpoint,model:p.embeddingModel,...(p.embeddingKeyEnv?{apiKeyEnv:p.embeddingKeyEnv}:{})};
  }catch{return undefined;}
}
const personaFields=p=>({personaPreset:p.personaPreset,personality:p.personality,backstory:p.backstory,initialMemory:p.initialMemory,skinModel:p.skinModel});
const accountSkinPath=dataDir=>join(dataDir,'body','minecraft-skin-bot.png');
const skinPreview=bytes=>bytes?'data:image/png;base64,'+bytes.toString('base64'):null;
function legacySkin(dataDir){
  try{const bytes=readFileSync(accountSkinPath(dataDir));return isSkinPng(bytes)?bytes:null;}catch{return null;}
}
async function checkedSkin(value,model){
  if(value===undefined||value===null)return null;
  try{
    let bytes=value;
    if(!Buffer.isBuffer(bytes)){
      if(typeof value!=='string'||value.length>350000)throw Error();
      bytes=Buffer.from(value,'base64');
      if(bytes.toString('base64')!==value)throw Error();
    }
    // Load the SDK only for an explicit skin operation, after native stream bootstrap.
    const core=await import('agent-mc-world/client');
    return core.configuredPlayerSkin({bytes,model}).bytes;
  }catch{throw Error('INVALID_SKIN');}
}
async function syncAccountSkin(dataDir,bytes,previousCardSkin){
  const path=accountSkinPath(dataDir);
  const cached=existsSync(path)?readFileSync(path):null;
  if(bytes){
    if(cached?.equals(bytes))return;
    const core=await import('agent-mc-world/client');
    if(core.setStoredSkin(join(dataDir,'body'),'bot',bytes).error)throw Error('INVALID_SKIN');
  }else if(cached){
    // Only discard a viewer copy when the original is safe on its card.
    if(previousCardSkin&&cached.equals(previousCardSkin))await unlink(path);
    else await rename(path,path+'.unbound-'+createHash('sha256').update(cached).digest('hex'));
  }
}
async function writePersona(file,text){
  const temporary=file+'.'+randomUUID()+'.tmp';
  try{await writeFile(temporary,text,{mode:0o600,flag:'wx'});await rename(temporary,file);}finally{await unlink(temporary).catch(()=>{});}
}

export async function createQuickSetup({directory,parseAddress,selection,modelInfo,launch,notebook,knowledge,listPresets,listModels,updater,log,adapterVersion,allocatePort=freePort,managedGoalsAvailable=()=>false}) {
  if(!isAbsolute(directory))throw Error('SETUP_UNAVAILABLE');
  directory=resolve(directory);const file=join(directory,'quick-setup.json');
  const cards=new CharacterCards(directory);
  let saved=null,profile=profileSettings(),presets=[],dshModels=[],phase='unconfigured',error=null,closed=false,changing=false,instance,pending=Promise.resolve(),epoch=0,cancel;
  try { saved=readSaved(JSON.parse(await readFile(file,'utf8')),directory,parseAddress);profile=readProfile(saved.config.dataDir,saved.config);phase='configured'; }
  catch(e){saved=null;if(e.code!=='ENOENT'){phase='failed';error='保存的配置无法读取；原数据已保留，请检查本机配置。';}}
  const publicFields=(card,hasStoredSkin)=>saved?{address:saved.fields.address,username:saved.fields.username,auth:saved.fields.auth,version:saved.fields.version,name:card?.name||saved.fields.name,goal:saved.fields.goal,
    serverMode:saved.config.serverMode??'none',goalMode:saved.config.goalMode??(saved.fields.goal?'custom':'manual'),
    ...profile,...(card?personaFields(card):{}),managedGoals:saved.config.managedGoals===true,hasLoginPassword:!!saved.config.minecraft.loginConfigFile,
    hasSession:existsSync(join(conversationDirectory(saved.config.dataDir,saved.config.sessionKey),'session-id.txt')),
    hasStoredSkin,useLocalSkin:hasStoredSkin&&profile.useLocalSkin,
    characterId:isCardId(saved.config.characterId)?saved.config.characterId:''}:null;
  const characterList=()=>{try{return cards.list().slice(0,50).map(c=>({id:c.id,name:c.name,personaPreset:c.personaPreset,personality:c.personality,
    backstory:c.backstory,initialMemory:c.initialMemory,skinModel:c.skinModel,updatedAt:c.updatedAt,memoryCount:c.memoryCount,hasSkin:c.hasSkin,
    ...(c.source?{source:c.source}:{})}));}catch{return [];}};
  let updating=false,installing=false,revision=randomUUID();
  const setupBusy=()=>closed||changing||['opening','enabled','stop-failed'].includes(phase);
  let disposing;
  const disposeCurrent=async()=>{
    if(disposing)return disposing;
    if(!instance)return;
    const old=instance;
    disposing=Promise.resolve().then(()=>old.dispose()).then(()=>{
      if(instance===old)instance=undefined;
    }).catch(()=>{
      // Keep the only handle. A later explicit stop must dispose this same body.
      phase='stop-failed';error=messages.STOP_UNCONFIRMED;
      throw Error('STOP_UNCONFIRMED');
    }).finally(()=>{disposing=undefined;});
    return disposing;
  };
  const restartRequired=()=>updater?.status?.()?.restartRequired===true;
  const installUpdate=async({channel,version,isBusy=setupBusy})=>{
    if(isBusy())throw Error(messages.SETUP_BUSY);
    if(restartRequired())return updater.status({channel});
    installing=true;
    try{return await updater.install({channel,version,isBusy});}
    finally{installing=false;}
  };
  const snapshot=()=>{let model=null;try{const s=selection();if(s?.provider&&s?.model)model={provider:s.provider,model:s.model};}catch{}
    const id=saved?.config.characterId,card=cards.read(id);
    const bytes=id?(card&&cards.readSkin(id)):saved&&legacySkin(saved.config.dataDir);
    return {phase,error,revision,fields:publicFields(card,!!bytes),model,dshModels,skinPreview:skinPreview(bytes),personaPresets:personaPresets(),dshPresets:presets,dshPresetsAvailable:typeof listPresets==='function',
      characters:characterList(),managedGoalsAvailable:managedGoalsAvailable(),adapterVersion:adapterVersion??null,update:updater?.status?.({channel:profile.updateChannel})??null,
      gameReady:false,sampledAt:new Date().toISOString()};};
  /** Bind legacy setups to a card on first start, keeping the existing memory identity. */
  const ensureBoundCard=async()=>{
    if(saved.config.characterId){
      const card=cards.read(saved.config.characterId);
      if(!card)throw Error('INVALID_CHARACTER');
      return card;
    }
    const skin=await checkedSkin(legacySkin(saved.config.dataDir),profile.skinModel);
    const card=cards.create({...personaFields(profile),name:saved.config.name??saved.fields.name},
      {memoryAgentId:saved.config.minecraft.memoryAgentId??'dsh:'+basename(saved.config.dataDir),source:'migrated-account'});
    if(skin)cards.setSkin(card.id,skin);
    saved.config.characterId=card.id;saved.config.characterCardDir=cards.dir(card.id);
    await atomicJson(file,saved);await atomicJson(selectionFile(saved.config.dataDir),selectedConversation(saved.config,saved.fields.name));
    return card;
  };
  const describe=async()=>{
    try{presets=(await listPresets?.()??[]).slice(0,50).map(p=>({id:String(p.id).slice(0,128),name:String(p.name??p.id).slice(0,160),
      description:String(p.description??'').slice(0,400),broken:!!p.broken}));}catch{presets=[];}
    try{dshModels=(await listModels?.()??[]).slice(0,100).map(m=>({provider:String(m.provider),providerLabel:String(m.providerLabel??m.provider),
      model:String(m.model),modelLabel:String(m.modelLabel??m.model)}));}catch{dshModels=[];}
    return snapshot();
  };
  const resolveSystem2Route=(p=profile)=>{
    if(p.mainModelProvider&&p.mainModelId)return{provider:p.mainModelProvider,model:p.mainModelId};
    try{const s=selection();if(s?.provider&&s?.model)return s;}catch{}
    return null;
  };
  const start=({automatic=false}={})=>{
    if(installing)throw Error(messages.UPDATE_BUSY);
    if(restartRequired())throw Error(messages.UPDATE_RESTART);
    revision=randomUUID();
    const current=++epoch;cancel=new AbortController();const signal=AbortSignal.any([cancel.signal,AbortSignal.timeout(30000)]);
    const active=()=>!closed&&epoch===current;
    const prevPending=pending;
    phase='opening';error=null;
    pending=Promise.resolve().then(async()=>{
      // Wait for any previous instance teardown/dispose to fully finish before starting again.
      await prevPending.catch(()=>{});
      await disposeCurrent();
      if(!active())return;
      // A console disconnect persists across a DSH restart, even with auto-connect enabled.
      const intent=connectionPreference(join(saved.config.dataDir,'connection-state.json'),saved.config.startPaused);
      if(automatic&&intent.paused){phase='configured';return;}
      if(!automatic)intent.set(false);
      if(saved.config.enabled!==true){saved.config.enabled=true;await atomicJson(file,saved);}
      // Fresh cross-session memory is rendered at each start; the prompt stays static within a session.
      if(!active())return;
      const card=await ensureBoundCard();
      const config=structuredClone(saved.config),route=resolveSystem2Route(profile);
      const skin=await checkedSkin(cards.readSkin(card.id),card.skinModel);
      if(!active())return;
      config.name=card.name||config.name||saved.fields.name;
      config.minecraft.skinModel=card.skinModel;
      config.minecraft.localSkinEnabled=!!skin&&profile.useLocalSkin;
      await syncAccountSkin(config.dataDir,skin);
      await writePersona(config.personaFile,renderPersona(config.name,card,cards.renderMemory(card.id)));
      if(config.managedGoals&&!managedGoalsAvailable())throw Error('MANAGED_GOALS_UNAVAILABLE');
      config.autonomy={...config.autonomy,mode:profile.continuousAutonomy?'continuous':'bounded'};
      config.autonomousWake=profile.autonomousWake===true;
      if(!route?.provider||!route?.model)throw Error('MODEL_NOT_CONFIGURED');
      const info=await cancellable(modelInfo(route.provider,route.model,signal),signal);
      if(!active())return;
      config.provider=route.provider;config.model=route.model;
      if(route.reasoningEffort!==undefined)config.reasoningEffort=String(route.reasoningEffort);
      else delete config.reasoningEffort;
      const max=info?.context?.contextWindow;
      const supported=Number.isSafeInteger(max)&&max>0?max:131072;
      config.contextTokens=profile.contextTokenLimit?Math.min(profile.contextTokenLimit,supported):supported;
      config.consolePort=await allocatePort();config.minecraft.viewerPort=profile.viewerEnabled?await allocatePort():0;
      for(let i=0;i<4&&config.minecraft.viewerPort&&config.consolePort===config.minecraft.viewerPort;i++)config.minecraft.viewerPort=await allocatePort();
      if(config.consolePort===config.minecraft.viewerPort)throw Error('PORT_UNAVAILABLE');
      if(!active())return;
      instance=await launch(config);
      if(!active())return; // stop/close owns teardown once the launch epoch changes.
      await cancellable(instance?.ready,signal); // Enabled is not evidence of authentication or a real world.
      if(active())phase='enabled';
    }).catch(async e=>{
      log?.warn?.('Minecraft agent startup failed: %s',e?.message??String(e));
      if(!active()||phase==='stop-failed')return;
      try{await disposeCurrent();}catch{return;}
      if(active()){phase='failed';error=messages[e?.message]??formatStartError(e,directory);}});
  };
  const persist=async(input,connect)=>{
      if(closed)throw Error('SETUP_UNAVAILABLE');
      if(installing)throw Error(messages.UPDATE_BUSY);
      if(connect&&restartRequired())throw Error(messages.UPDATE_RESTART);
      if(setupBusy())throw Error('SETUP_BUSY');changing=true;
      try{
        const fields=setupFields(input,parseAddress);
        const dataDir=accountDirectory(directory,fields),same=saved?.config?.dataDir===dataDir;
        if(input.newSession!==undefined&&typeof input.newSession!=='boolean')throw Error('INVALID_PROFILE');
        if(input.managedGoals!==undefined&&typeof input.managedGoals!=='boolean')throw Error('INVALID_PROFILE');
        const previous = same ? selectedConversation(saved.config, saved.fields.name) : await readConversationSelection(dataDir);
        const managedGoals = input.managedGoals ?? previous?.managedGoals ?? false;
        const serverMode=input.serverMode??previous?.serverMode??(previous?'none':'auto');
        const serverPack=selectPack(serverMode,fields.host,fields.port);
        if (managedGoals && !managedGoalsAvailable() && (connect || !previous?.managedGoals)) throw Error('MANAGED_GOALS_UNAVAILABLE');
        const personaFile = join(dataDir, 'persona.md');
        const previousProfile = same ? profile : previous ? readProfile(dataDir, { personaFile, dshPreset: previous.dshPreset }) : {};
        // Character card: an explicit choice wins; otherwise keep the account's bound card.
        const requestedCard = input.characterId;
        if (requestedCard !== undefined && requestedCard !== '' && requestedCard !== 'new' && !isCardId(requestedCard)) throw Error('INVALID_CHARACTER');
        const currentCardId = isCardId(previous?.characterId) ? previous.characterId : undefined;
        const selectedId = requestedCard==='new' ? undefined : requestedCard || currentCardId;
        let card = cards.read(selectedId);
        if (selectedId && !card) throw Error('INVALID_CHARACTER');
        const switchesCard = !!previous && (requestedCard==='new' || selectedId!==currentCardId);
        const leaving = saved && (!same || switchesCard);
        const outgoing = leaving && cards.read(saved.config.characterId);
        // Old clients post entire forms. Unchanged account snapshots are not edits to a shared card.
        const edits = {...input};
        const copiedTask=leaving&&fields.goal&&fields.goal===saved.fields.goal;
        if(copiedTask)fields.goal='';
        if(input.goal===undefined&&!switchesCard&&input.goalMode!=='server'&&input.goalMode!=='manual')fields.goal=previous?.goal??'';
        let goalMode=copiedTask?'manual':input.goalMode??(fields.goal?'custom':
          previous?.goalMode==='server'?'server':previous||managedGoals?'manual':'server');
        if(!['server','custom','manual'].includes(goalMode))throw Error('INVALID_PROFILE');
        if(goalMode==='custom'&&!fields.goal)throw Error('GOAL_REQUIRED');
        if(goalMode!=='custom')fields.goal='';
        if(managedGoals&&(serverPack!=='none'||goalMode==='server'))throw Error('DRIVER_CONFLICT');
        if(!previous||goalMode!==previous.goalMode){
          edits.continuousAutonomy??=goalMode==='server';
          edits.autonomousWake??=goalMode==='server';
          if(!previous)edits.toolProfile??='full';
        }
        if(goalMode==='manual'){edits.continuousAutonomy=false;edits.autonomousWake=false;}
        for(const key of Object.keys(personaFields(profile))){
          if((card && edits[key]===previousProfile[key]) || (leaving && (edits[key]===profile[key] || edits[key]===outgoing?.[key])))delete edits[key];
        }
        const inheritedName=leaving && (input.name===saved.fields.name || input.name===outgoing?.name);
        if(!input.name?.trim() || inheritedName || (card && input.name===previous?.name)){
          fields.name=card?.name || (!switchesCard && previous?.name) || (fields.auth==='offline'?fields.username:'Minecraft Agent');
        }
        if(fields.auth==='microsoft'&&fields.name.toLowerCase()===fields.username.toLowerCase())fields.name='Minecraft Agent';
        if (previous && input.version === undefined) fields.version = previous.version;
        const base = (card || requestedCard==='new') ? {...previousProfile,...personaFields(card??profileSettings())} : previousProfile;
        // Social consent belongs to this account and card, never to the shared
        // persona. Older clients may submit the entire outgoing form again.
        if(switchesCard || (saved && !same)){
          edits.companionAccounts=switchesCard?'':previousProfile.companionAccounts??'';
          edits.partyReplies=!switchesCard&&previousProfile.partyReplies===true;
        }
        if(serverPack!=='qiandengji'||managedGoals||previous?.partyAssist===false)edits.partyReplies=false;
        const nextProfile = profileSettings(edits,base);
        const route=resolveSystem2Route(nextProfile);
        if(connect&&(!route?.provider||!route?.model))throw Error('MODEL_NOT_CONFIGURED');
        const changesPreset = previous && nextProfile.dshPreset !== previous.dshPreset;
        const previousKey = previous?.sessionKey ?? undefined;
        const oldSession = previous && existsSync(join(conversationDirectory(dataDir, previousKey), 'session-id.txt'));
        if(changesPreset&&oldSession&&input.newSession!==true)throw Error('PRESET_SESSION_LOCKED');
        if(switchesCard&&oldSession&&input.newSession!==true)throw Error('CHARACTER_SESSION_LOCKED');
        const sessionKey = input.newSession === true ? randomUUID() : previousKey;
        if(changesPreset&&oldSession&&goalMode==='custom'){fields.goal='';goalMode='manual';nextProfile.continuousAutonomy=false;nextProfile.autonomousWake=false;}
        if(nextProfile.dshPreset){await describe();if(!presets.some(p=>p.id===nextProfile.dshPreset&&!p.broken))throw Error('PRESET_UNAVAILABLE');}
        const upload=input.skinPngBase64!==undefined;
        const legacy=previous&&!currentCardId&&!switchesCard;
        if(upload&&typeof input.skinPngBase64!=='string')throw Error('INVALID_SKIN');
        const bytes=upload?input.skinPngBase64:card?cards.readSkin(card.id):legacy?legacySkin(dataDir):null;
        const skin=await checkedSkin(bytes,nextProfile.skinModel);
        if(upload)nextProfile.useLocalSkin=true;
        else if(switchesCard || (card&&!previous))nextProfile.useLocalSkin=!!skin && input.useLocalSkin!==false;
        else if(!skin && (input.useLocalSkin!==true || (leaving&&!previous)))nextProfile.useLocalSkin=false;
        if(nextProfile.useLocalSkin&&!skin)throw Error('INVALID_SKIN');
        // The active file stays authoritative until its atomic replacement. Persist
        // the outgoing selection first so interruption cannot strand its session.
        if (saved && !same) {
          await mkdir(saved.config.dataDir, { recursive: true, mode: 0o700 });
          await atomicJson(selectionFile(saved.config.dataDir), selectedConversation(saved.config, saved.fields.name));
        }
        await mkdir(dataDir,{recursive:true,mode:0o700});
        // Legacy accounts migrate onto a card that keeps their memory identity.
        const persona={...personaFields(nextProfile),name:fields.name};
        if(!card)card=cards.create(persona,
          requestedCard!=='new'&&previous?{memoryAgentId:previous.memoryAgentId??'dsh:'+basename(dataDir),source:'migrated-account'}:{});
        else if(Object.keys(persona).some(key=>persona[key]!==card[key]))card=cards.update(card.id,persona);
        if(skin&&(upload||legacy))cards.setSkin(card.id,skin);
        await writePersona(personaFile,renderPersona(fields.name,nextProfile,cards.renderMemory(card.id)));
        await atomicJson(join(dataDir,'character.json'),nextProfile);
        await syncAccountSkin(dataDir,skin,!skin&&currentCardId&&cards.readSkin(currentCardId));
        const retrievalEmbeddings=retrievalEmbeddingsFor(nextProfile);
        const minecraft={enabled:true,host:fields.host,port:fields.port,auth:fields.auth,username:fields.username,version:fields.version,
          ...(serverPack==='qiandengji'?{preserveLoginName:true,loginConfirmation:'mc-auth-success'}:{}),
          perception:{mineralVision:nextProfile.mineralVision},localSkinEnabled:nextProfile.useLocalSkin,skinModel:nextProfile.skinModel,remoteTextures:nextProfile.serverSkins,
          memoryAgentId:!switchesCard&&previous?.memoryAgentId?previous.memoryAgentId:card.memoryAgentId,
          ...(nextProfile.minedojoIndexFile?{knowledge:{minedojo:{indexFile:nextProfile.minedojoIndexFile,retrieval:nextProfile.minedojoRetrieval}}}:{}),
          ...(retrievalEmbeddings?{retrievalEmbeddings}:{}),
          memory:{mode:nextProfile.notebookMode,...nextProfile.notebookMode==='vector'?{endpoint:nextProfile.embeddingEndpoint,model:nextProfile.embeddingModel,apiKeyEnv:nextProfile.embeddingKeyEnv}:{}}};
        if(fields.loginPassword||previous?.hasLoginPassword&&previous.serverMode!==serverMode){
          const secret=join(dataDir,'server-login.password');
          if(fields.loginPassword)await writeFile(secret,fields.loginPassword,{mode:0o600});
          minecraft.loginConfigFile=join(dataDir,'server-login.json');
          await atomicJson(minecraft.loginConfigFile,{enabled:true,accounts:[{server:`${fields.host}:${fields.port}`,username:fields.username,
            credentialFile:secret,credentialFormat:'file',command:'login',
            requestMarkers:serverPack==='qiandengji'?['MC_AUTH_LOGIN']:['请使用 /login','请输入 /login','Please login','Please use /login'],successMarkers:serverPack==='qiandengji'?['MC_AUTH_SUCCESS']:['登录成功','成功登录','Successfully logged in','Login successful'],
            failureMarkers:serverPack==='qiandengji'?['MC_AUTH_FAILED','MC_AUTH_2FA']:['密码错误','登录失败','Wrong password','Invalid password']}]});
        }else if(previous?.hasLoginPassword)minecraft.loginConfigFile=join(dataDir,'server-login.json');
        const system1=nextProfile.system1Mode==='custom'?{
          mode:'custom',
          protocol:nextProfile.system1Protocol,
          endpoint:nextProfile.system1Endpoint,
          ...(nextProfile.system1Model?{model:nextProfile.system1Model}:{}),
          ...(nextProfile.system1ApiKeyEnv?{apiKeyEnv:nextProfile.system1ApiKeyEnv}:{}),
          timeoutMs:nextProfile.system1TimeoutMs,
          combatMode:nextProfile.system1CombatMode,
        }:{mode:'off'};
        const config=playConfig({enabled:connect,managedGoals,handleSignals:false,name:fields.name,dataDir,personaFile,serverPack,serverMode,goalMode,
          ...(goalMode==='server'?{playStyle:'server'}:{}),maxTokens:6000,minStepIntervalMs:250,
          minecraft,system1,autonomousWake:nextProfile.autonomousWake,autonomy:{mode:nextProfile.continuousAutonomy?'continuous':'bounded',
            ...(nextProfile.continuousAutonomy&&!managedGoals&&nextProfile.companionAccounts
                ?{companions:nextProfile.companionAccounts.split(', ')}:{}),
            ...(nextProfile.partyReplies?{partyReplies:true}:{}),
            ...(previous?.partyAssist===false?{partyAssist:false}:{}),
            ...(previous?.readJournalOnResume===false?{readJournalOnResume:false}:{})},wake:{publicChat:nextProfile.listenPublicChat},tools:{profile:nextProfile.toolProfile},...(sessionKey?{sessionKey}:{}),...(nextProfile.dshPreset?{dshPreset:nextProfile.dshPreset}:{}),...(fields.goal?{goal:fields.goal}:{}),
          characterId:card.id,characterCardDir:cards.dir(card.id)});
        const next={schema:'dsh-mc-quick-setup/v2',fields:{address:`${fields.host.includes(':')?'['+fields.host+']':fields.host}:${fields.port}`,
          username:fields.username,auth:fields.auth,version:fields.version,name:fields.name,goal:fields.goal},config};
        await mkdir(directory,{recursive:true,mode:0o700});await atomicJson(file,next);
        connectionPreference(join(dataDir,'connection-state.json')).set(!connect);
        saved=next;profile=nextProfile;revision=randomUUID();
        if(connect)start();else{phase='configured';error=null;}return snapshot();
      }catch(e){throw Error(messages[e.message]??messages.SAVE_FAILED);}finally{changing=false;}
  };
  return {snapshot,describe,revision:()=>revision,configure:input=>persist(input,true),save:input=>persist(input,false),
    async knowledge(args){
      if(closed||!saved||changing||typeof knowledge!=='function')throw Error('SETUP_UNAVAILABLE');
      if(!['help','sources','search','get'].includes(args?.action))throw Error('INVALID_PROFILE');
      return knowledge(saved.config,args);
    },
    async notebook(args){
      if(closed||!saved||changing||phase==='opening'||phase==='stop-failed')throw Error('SETUP_BUSY');
      if(!['help','search','get','remember','revise','archive'].includes(args?.action))throw Error('INVALID_PROFILE');
      if(['remember','revise'].includes(args.action))args={...args,source:{kind:'user_report',speaker:'owner',reference:'dsh-owner-notebook:'+randomUUID()}};
      return phase==='enabled'?instance.notebook(args):notebook(saved.config,args);
    },
    retry(){if(!saved||setupBusy())throw Error(messages.SETUP_BUSY);start();return snapshot();},
    connect(){if(!saved||setupBusy())throw Error(messages.SETUP_BUSY);start();return snapshot();},
    async update(args){
      if(closed)throw Error('SETUP_UNAVAILABLE');
      if(typeof updater?.check!=='function')throw Error('SETUP_UNAVAILABLE');
      const op=args?.op??'status';
      if(!['status','check','install'].includes(op))throw Error('INVALID_PROFILE');
      const channel=args?.channel??profile.updateChannel??'prerelease';
      if(!['stable','prerelease'].includes(channel))throw Error('INVALID_PROFILE');
      if(op==='status')return {update:updater.status({channel}),...args?.summaryOnly===true?{}:{state:snapshot()}};
      if(updating)throw Error(messages.UPDATE_BUSY);
      updating=true;
      try{
        const value=op==='check'?await updater.check({channel,force:true})
          :await installUpdate({channel,version:args?.version});
        return {update:value,state:{...snapshot(),update:value}};
      }finally{updating=false;}
    },
    async autoUpdateCheck(){
      if(closed||updating||!updater?.maybeAutoCheck||!profile.autoCheckUpdates)return;
      const selected=profile,initialEpoch=epoch;
      updating=true;
      try{
        return await updater.maybeAutoCheck({
          autoCheckUpdates:true,
          autoInstallUpdates:profile.autoInstallUpdates&&!setupBusy(),
          channel:profile.updateChannel??'prerelease',
          isBusy:()=>setupBusy()||selected!==profile||initialEpoch!==epoch,
          runInstall:installUpdate,
        });
      }catch(e){log?.warn?.('Minecraft auto-update skipped: %s',e?.message??String(e));}
      finally{updating=false;}
    },
    /** Owner-only card library. Creating a card never binds an account or starts a connection. */
    async card(args){
      if(closed||changing)throw Error('SETUP_BUSY');
      const op=args?.op;
      if(op==='list')return {state:snapshot()};
      if(op==='create'){
        const name=field(args.name,'INVALID_NAME',80);
        const persona=personaFields(profileSettings(personaFields(args)));
        if(args.skinPngBase64!==undefined&&typeof args.skinPngBase64!=='string')throw Error('INVALID_SKIN');
        const skin=await checkedSkin(args.skinPngBase64,persona.skinModel);
        if(closed||changing)throw Error('SETUP_BUSY');
        const card=cards.create({name,...persona});
        if(skin)cards.setSkin(card.id,skin);
        return {card:{id:card.id,name:card.name},state:snapshot()};
      }
      if(op==='import'){const card=cards.import(args);return {card:{id:card.id,name:card.name},state:snapshot()};}
      if(!isCardId(args?.id)||!cards.read(args.id))throw Error('INVALID_CHARACTER');
      if(op==='preview')return {skinPreview:skinPreview(cards.readSkin(args.id))};
      if(op==='export')return {export:cards.export(args.id)};
      if(op==='duplicate'){const card=cards.duplicate(args.id);return {card:{id:card.id,name:card.name},state:snapshot()};}
      if(op==='delete'){assertCardUnused(directory,file,saved,args.id);cards.remove(args.id);return {state:snapshot()};}
      if(op==='memory')return {entries:[...cards.memory(args.id).entries].reverse()};
      if(op==='forget'){cards.forget(args.id,String(args.entryId??''));return {entries:[...cards.memory(args.id).entries].reverse(),state:snapshot()};}
      if(op==='remember'){if(!MEMORY_KINDS.includes(args.kind))throw Error('INVALID_MEMORY');
        cards.remember(args.id,{kind:args.kind,text:args.text,source:{kind:'owner',reference:'dsh-owner-card:'+randomUUID()}});
        return {entries:[...cards.memory(args.id).entries].reverse(),state:snapshot()};}
      throw Error('INVALID_PROFILE');
    },
    async stop(){
      if(installing)throw Error(messages.UPDATE_BUSY);
      if(closed||changing)throw Error('SETUP_BUSY');changing=true;
      // Invalidate launch synchronously. It may already be writing enabled=true,
      // so its final write must settle before we persist the explicit stop.
      revision=randomUUID();epoch++;cancel?.abort();
      try{
        await pending;
        try{await disposeCurrent();}
        finally{
          if(saved){
            saved.config.enabled=false;
            connectionPreference(join(saved.config.dataDir,'connection-state.json')).set(true);
            await atomicJson(file,saved);
          }
        }
        phase=saved?'configured':'unconfigured';error=null;return snapshot();
      }catch{
        phase='stop-failed';error=messages.STOP_UNCONFIRMED;
        throw Error('STOP_UNCONFIRMED');
      }finally{changing=false;}
    },
    resume(){if(!installing&&!restartRequired()&&saved?.config.enabled===true&&profile.autoConnectOnStartup===true&&phase==='configured')start({automatic:true});},
    async close(){closed=true;epoch++;cancel?.abort();await pending;await disposeCurrent();},
  };
}

/** Owner-only carrier, deliberately separate from model metrics and public game/OBS views. */
export function attachQuickSetup(ctx,setup) {
  let closed=false;
  ctx.inject(['connection','webServer'],scoped=>{
    scoped.connection.fetch.register({path:'/api/mc-harness/setup',methods:['POST'],requestBody:'buffered',fetch:async request=>{
      if(closed)return new Response('Disposed',{status:410});
      let body;try{const text=await request.text();if(text.length>6*1024*1024)throw Error();body=JSON.parse(text);}catch{return new Response('Invalid request',{status:400});}
      const parsed=clientRequestSchema.safeParse(body);
      if(!parsed.success||parsed.data.method!=='mc-harness/setup')return new Response('Invalid setup envelope',{status:400});
      const {payload,rpcId}=parsed.data;let result;
      if(!['state','configure','save','retry','connect','stop','notebook','knowledge','card','update'].includes(payload?.action))return new Response('Invalid setup action',{status:400});
      // Existing clients may omit a revision. Current panels must not start,
      // stop or edit an account selected by another window since their last read.
      if(payload.action!=='state'&&payload.revision!==undefined&&payload.revision!==setup.revision()){
        result={ok:false,error:{code:'setup-changed',message:'另一窗口已切换配置或游戏状态。请重新检查当前账号和会话。',details:{}}};
      }else try{result={ok:true,value:payload.action==='state'?await setup.describe():payload.action==='configure'?await setup.configure(payload.config):payload.action==='save'?await setup.save(payload.config):payload.action==='notebook'?await setup.notebook(payload.config):payload.action==='knowledge'?await setup.knowledge(payload.config):payload.action==='card'?await setup.card(payload.config):payload.action==='update'?await setup.update(payload.config):payload.action==='stop'?await setup.stop():payload.action==='connect'?setup.connect():setup.retry()};}
      catch(e){result={ok:false,error:{code:'setup-unavailable',message:payload.action==='notebook'?'笔记操作未确认；请刷新并核对最新版本后重试，原记录已保留。':messages[e.message]??(Object.values(messages).includes(e.message)?e.message:'配置暂不可用；原身份与数据已保留，请重试。'),details:{}}};}
      return Response.json({type:'server-response',rpcId,result},{headers:{'cache-control':'no-store'}});
    }});
  });
  const updateTimer=typeof setup.autoUpdateCheck==='function'?setTimeout(()=>{if(!closed)void setup.autoUpdateCheck();},8000):undefined;
  updateTimer?.unref?.();
  ctx.effect(()=>async()=>{closed=true;clearTimeout(updateTimer);await setup.close();});
  setup.resume();
}
