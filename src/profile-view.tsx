import {useState,useEffect} from 'react';
import {objectives,selectPack} from './play-defaults.mjs';
import {NotebookView} from './notebook-view';
import {CharacterCardPanel,CARD_CSS} from './character-card-view';
const defaults={address:'',username:'',auth:'offline',version:'auto',name:'',goal:'',serverMode:'auto',goalMode:'server',personaPreset:'custom',personality:'',backstory:'',initialMemory:'',continuousAutonomy:true,autonomousWake:true,companionAccounts:'',partyReplies:false,contextTokenLimit:0,autoConnectOnStartup:false,managedGoals:false,mineralVision:false,viewerEnabled:true,listenPublicChat:true,toolProfile:'full',skinModel:'classic',useLocalSkin:false,notebookMode:'local-vector',minedojoIndexFile:'',minedojoRetrieval:'hybrid',embeddingEndpoint:'',embeddingModel:'',embeddingKeyEnv:'',dshPreset:'',newSession:false,characterId:'',mainModelProvider:'',mainModelId:'',system1Mode:'off',system1Protocol:'native',system1Endpoint:'',system1Model:'',system1ApiKeyEnv:'',system1TimeoutMs:2000,system1CombatMode:'shadow',autoCheckUpdates:true,autoInstallUpdates:false,updateChannel:'prerelease'};
const tabs=[['connection','连接与目标'],['persona','角色卡与记忆'],['notebook','服务器笔记'],['perception','感知与工具'],['plugins','DSH 插件'],['updates','版本更新']];
const cardFields=['name','personality','personaPreset','backstory','initialMemory','skinModel'];
const identityFields = ['address', 'auth', 'username'];
function formFields(saved:any){
  if(!saved)return {...defaults};
  return {...defaults,serverMode:'none',goalMode:saved.goal?'custom':'manual',
    continuousAutonomy:false,autonomousWake:false,toolProfile:'lean',...saved};
}
function identityAddress(address: string) {
  return address.trim().toLowerCase().replace(/:25565$/, '').replace(/^\[(.*)\]$/, '$1');
}

export function QuickSetupView({state,onAction,onBack,initialTab='connection',connection,loginUrl,sessionError,onRefresh}: {
  state:any;onAction:(action:string,config?:any)=>Promise<any>;onBack?:()=>void;initialTab?:string;connection?:string;
  loginUrl?:string;sessionError?:string;onRefresh?:()=>void;
}) {
  const [fields,setFields]=useState<any>(()=>formFields(state.fields));
  const [editedFields, setEditedFields] = useState(() => new Set<string>());
  const [tab,setTab]=useState(initialTab),[password,setPassword]=useState(''),[skin,setSkin]=useState<string>();
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
  const [referenceInfo,setReferenceInfo]=useState<any>();
  const [updateInfo,setUpdateInfo]=useState<any>(state.update??null);
  const [confirm,setConfirm]=useState(''),[cardPreview,setCardPreview]=useState<any>(null);
  const [lock]=useState(()=>({active:false,header:null as HTMLElement|null}));
  const reveal=()=>lock.header?.scrollIntoView({block:'start'});
  const stopFailed=state.phase==='stop-failed';
  const opening=state.phase==='opening'||state.phase==='enabled'||stopFailed,stopping=state.phase==='stopping';
  const saved=!!state.fields,original=formFields(state.fields);
  const [serverHost,serverPort]=fields.address.trim().split(':');
  const pack=selectPack(fields.serverMode,serverHost,Number(serverPort));
  const automatic=fields.goalMode==='server';
  const changedIdentity=saved&&(identityAddress(fields.address)!==identityAddress(original.address)
    ||fields.auth!==original.auth||fields.username.trim()!==original.username.trim());
  const destination=changedIdentity&&!editedFields.has('characterId');
  const switchingCard=!changedIdentity&&!!original.hasSession&&!!fields.characterId&&fields.characterId!==original.characterId;
  const changingCompanionCard=saved&&!!fields.characterId&&fields.characterId!==original.characterId;
  const canReply=!!fields.continuousAutonomy&&!fields.managedGoals&&!changedIdentity&&!changingCompanionCard&&!!fields.companionAccounts.trim();
  const pendingCard=!!skin||cardFields.some(key=>editedFields.has(key));
  const dirty=!!password||!!skin||editedFields.size>0;
  const [inspectionChannel,setInspectionChannel]=useState<string>();
  const channel=inspectionChannel??fields.updateChannel;
  const u=updateInfo;
  const currentUpdate=u?.channel===channel?u:null;
  const restart=!!u?.restartRequired;
  const locked=busy||opening||stopping||!!u?.installing;
  const canSave=!!(fields.address.trim()&&fields.username.trim());
  const activeCard=state.characters?.find((c:any)=>c.id===fields.characterId);
  const otherSkin=!destination&&activeCard?.hasSkin&&fields.characterId!==original.characterId;
  const preview=skin?'data:image/png;base64,'+skin:destination?null:fields.characterId===original.characterId?state.skinPreview:
    cardPreview?.id===fields.characterId?cardPreview.src:null;
  useEffect(()=>{
    if(!dirty)setFields(formFields(state.fields));
  },[state.fields]);
  useEffect(()=>{if(state.update)setUpdateInfo(state.update);},[state.update]);
  // The host may check or install an update after the page opens. Read only
  // its local status, and never let an old probe replace an explicit action.
  useEffect(()=>{
    if(busy||stopping||!state.update||(!u?.installing&&u?.phase!=='checking'&&!fields.autoCheckUpdates))return;
    let active=true,timer:ReturnType<typeof setTimeout>;
    const poll=async()=>{
      try{
        const result=await onAction('update',{op:'status',channel,summaryOnly:true});
        if(active&&!lock.active&&result?.update)setUpdateInfo(result.update);
      }catch{/* Host reloads can temporarily interrupt discovery. */}
      if(active)timer=setTimeout(poll,delay);
    };
    const delay=u?.installing||u?.phase==='checking'?1500:12000;
    timer=setTimeout(poll,delay);
    return ()=>{active=false;clearTimeout(timer);};
  },[busy,stopping,channel,!!state.update,u?.installing,u?.phase,fields.autoCheckUpdates,state.revision]);
  useEffect(()=>{
    if(!otherSkin)return;
    let active=true;
    const id=fields.characterId;
    onAction('card',{op:'preview',id}).then(value=>{
      if(active)setCardPreview({id,src:value?.skinPreview});
    }).catch(()=>{if(active)setCardPreview({id,failed:true});});
    return ()=>{active=false;};
  },[fields.characterId,otherSkin]);
  const updateFields=(patch:Record<string,unknown>)=>{
    setConfirm('');setNotice('');setError('');
    setFields((value:any)=>({...value,...patch}));
    setEditedFields(keys=>new Set([...keys,...Object.keys(patch)]));
  };
  const field=(key:string)=>(e:any)=>{
    const value=e.target.type==='checkbox'?e.target.checked:e.target.value;
    if(identityFields.includes(key)){
      setPassword('');setReferenceInfo(undefined);
      // Restore destination data on save. Never show the outgoing goal as an editable destination goal.
      const next={...fields,[key]:value};
      const away=saved&&(identityAddress(next.address)!==identityAddress(original.address)
        ||next.auth!==original.auth||next.username.trim()!==original.username.trim());
      if(away!==changedIdentity){
        setFields((before:any)=>({...before,...Object.fromEntries(Object.keys(defaults)
          .filter(k=>!identityFields.includes(k)&&!editedFields.has(k)).map(k=>[k,(away?defaults:original)[k]]))}));
      }
    }
    if(key==='companionAccounts'){
      updateFields({companionAccounts:value,partyReplies:false});
      return;
    }
    if(key==='goalMode'){
      const auto=value==='server';
      updateFields({goalMode:value,continuousAutonomy:auto,autonomousWake:auto,
        ...(auto?{managedGoals:false,toolProfile:'full'}:{})});
      return;
    }
    if(key==='goal'&&value.trim()){
      setFields((prev:any)=>prev.goalMode==='custom'?prev:{...prev,goalMode:'custom',continuousAutonomy:false,autonomousWake:false});
    }
    updateFields({[key]:value,...key==='continuousAutonomy'&&!value?{autonomousWake:false}:{}});
  };
  const action=async(kind:string,overrides:any={})=>{
    if(lock.active||stopping||u?.installing||(opening&&kind!=='stop')||(restart&&kind!=='save'&&kind!=='stop'))return;
    lock.active=true;setBusy(true);setError('');setNotice('');setConfirm('');
    const newSession=!!(switchingCard||overrides.newSession||fields.newSession);
    // Send only explicit edits across identities. Resolve the saved card on the host
    // instead of rewriting it from a potentially stale copy of the form.
    const draft=changedIdentity?Object.fromEntries([...new Set([...identityFields,...editedFields])]
      .map(key=>[key,fields[key]])):{...fields};
    if(activeCard)for(const key of cardFields)if(!editedFields.has(key))delete draft[key];
    if(fields.goalMode!=='custom'&&'goal' in draft)draft.goal='';
    if(changedIdentity||changingCompanionCard){delete draft.companionAccounts;delete draft.partyReplies;}
    if(newSession)draft.newSession=true;
    try{
      const value=await onAction(kind,kind==='save'||kind==='configure'
        ?{...draft,...password?{loginPassword:password}:{},...skin?{skinPngBase64:skin}:{}}:undefined);
      if(value?.fields){
        setInspectionChannel(undefined);
        setFields(formFields(value.fields));setEditedFields(new Set());setSkin(undefined);setCardPreview(null);
      }
      if(kind==='save')setNotice(newSession?'新会话已准备，旧会话、角色卡和笔记已保留。尚未连接游戏。':'配置已保存。可随时开始游戏。');
      if(kind==='stop'&&value)setNotice('已结束游戏。会话、角色卡和笔记已保留。');
    }catch(e:any){
      setError(e.message||'操作未确认，请先检查当前状态。');
      if(!canSave)setTab('connection');
    }finally{setPassword('');lock.active=false;setBusy(false);reveal();}
  };
  const upload=async(e:any)=>{const file=e.target.files?.[0];if(!file||lock.active)return;lock.active=true;setBusy(true);setError('');
    try{if(file.size>256*1024||file.type!=='image/png')throw Error('请选择最大 256 KiB 的 PNG 皮肤。');
      const data=await new Promise<string>((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(String(r.result));r.onerror=reject;r.readAsDataURL(file);});
      const image=await createImageBitmap(file);const valid=image.width===64&&(image.height===64||image.height===32);image.close();
      if(!valid)throw Error('请选择 64×64 或 64×32 PNG。');setSkin(data.split(',')[1]);updateFields({useLocalSkin:true});
    }catch(e:any){setError(e.message||'无法读取皮肤。');}finally{lock.active=false;setBusy(false);e.target.value='';}};
  const choose=(id:string)=>{const p=state.personaPresets?.find((p:any)=>p.id===id);updateFields({personaPreset:id,...p?{name:p.name,personality:p.personality,backstory:p.backstory}:{}});};
  const selectCard=(card:any|null)=>{
    setSkin(undefined);setCardPreview(null);setConfirm('');setError('');setNotice('');
    const returning=!changedIdentity&&card&&card.id===original.characterId;
    const value=card??{...defaults,characterId:'new'};
    setFields((prev:any)=>({...prev,...Object.fromEntries(cardFields.map(k=>[k,value[k]??defaults[k as keyof typeof defaults]])),
      characterId:card?.id??'new',goal:returning?original.goal:'',goalMode:returning?original.goalMode:prev.goalMode==='custom'?'manual':prev.goalMode,
      useLocalSkin:returning?original.useLocalSkin:!!card?.hasSkin}));
    setEditedFields(keys=>new Set([...Array.from(keys).filter(k=>!cardFields.includes(k)&&k!=='goal'),'characterId','useLocalSkin']));
  };
  const checkReferences=async()=>{if(busy)return;setBusy(true);setError('');setReferenceInfo(undefined);
    try{setReferenceInfo(await onAction('knowledge',{action:'help'}));}catch{setError('索引检查未通过。请先保存配置，核对索引文件与版本；不影响原版知识和服务器笔记。');}finally{setBusy(false);}};
  const runUpdate=async(op:'check'|'install')=>{
    if(lock.active||stopping||u?.installing)return;
    if(op==='install'&&(locked||restart||!currentUpdate?.updateAvailable||!currentUpdate.latest?.version||installDirty))return;
    lock.active=true;setBusy(true);setError('');setNotice('');setConfirm('');
    try{
      const res=await onAction('update',{op,channel,...op==='install'?{version:currentUpdate.latest.version}:{}});
      const result=res?.update??res;
      if(!result)throw Error('未收到版本信息，请重新检查。');
      setUpdateInfo(result);
      if(result.phase==='applied')setNotice('已更新至 v'+result.installedVersion+'，插件已重新加载。');
    }catch(e:any){setError(e.message||'更新操作未确认，请重新检查版本。');setUpdateInfo({...u,updateAvailable:false,latest:null,checkedAt:null});}
    finally{lock.active=false;setBusy(false);}
  };
  const hasMainModel=Boolean(state.model||(fields.mainModelProvider&&fields.mainModelId));
  const sys2Summary=fields.mainModelProvider&&fields.mainModelId
    ?`${fields.mainModelProvider} / ${fields.mainModelId}（本角色指定）`
    :state.model?`${state.model.provider} / ${state.model.model}`:'尚未配置，请先在 DSH 选择模型或在下方高级设置指定';
  const sys1Summary=fields.system1Mode==='custom'
    ?`已启用专用决策端点（${fields.system1Model||fields.system1Protocol}）`
    :'未启用（默认：向量检索 + 系统 2 LLM 决策）';
  const dshModelList:any[]=Array.isArray(state.dshModels)?state.dshModels:[];
  const dshRouteValue=fields.mainModelProvider&&fields.mainModelId?`${fields.mainModelProvider}\n${fields.mainModelId}`:'';
  const hasSavedDshRoute=Boolean(dshRouteValue)&&!dshModelList.some(m=>`${m.provider}\n${m.model}`===dshRouteValue);
  const fullError=error||state.error;
  const sessionBusyError=typeof fullError==='string'&&(fullError.includes('原会话正被 DSH 其他窗口占用')||fullError.includes('SESSION_IN_USE'));
  const installDirty=!!password||!!skin||[...editedFields].some(key=>key!=='updateChannel');
  const missingModel=!hasMainModel||!!fields.mainModelProvider!==!!fields.mainModelId;
  const startDisabled=locked||!canSave||restart||missingModel;
  const start=()=>{if(!startDisabled)return action(dirty||!saved?'configure':state.phase==='failed'?'retry':'connect');};
  const changeTab=(id:string)=>{setConfirm('');setNotice('');setTab(id);reveal();};
  const status=stopFailed?'停止未确认':u?.installing?'正在安装更新…':stopping?'正在结束游戏…':state.phase==='opening'?'正在启动…':opening?
    (connection==='ready'?'游戏已连接':connection==='paused'?'已暂停':connection==='waiting'?'游戏未就绪':'Agent 已启用 · 连接待确认'):
    restart?'等待重启 DSH':dirty?'有未保存的更改':state.phase==='failed'?'启动未完成':saved?'已保存 · 未启动':'首次设置';
  const cardName=destination?'沿用目标账号设置':fields.name.trim()||activeCard?.name||(fields.characterId==='new'?'新角色卡':'随账号创建');
  const account=fields.auth==='microsoft'?'微软账号':fields.username.trim()||'未填账号';
  const server=fields.address.trim()||'未填服务器';
  const sessionChoice=typeof fullError==='string'&&fullError.includes('请勾选新建会话');
  const startLabel=dirty||!saved?'保存并开始游戏':state.phase==='failed'?'重新连接':'开始游戏';
  const installKey='install:'+channel+':'+currentUpdate?.latest?.version;
  const canInstall=!locked&&!restart&&!installDirty&&currentUpdate?.updateAvailable&&!currentUpdate.error;
  const copyPath=async()=>{
    try{await navigator.clipboard.writeText(currentUpdate.downloadedPath);setNotice('已复制安装包路径。');}
    catch{setError('无法访问剪贴板，请选中下方路径手动复制。');}
  };
  const discard=()=>{
    setFields(original);setEditedFields(new Set());setSkin(undefined);setPassword('');setError('');setNotice('');
    setConfirm('');setReferenceInfo(undefined);setCardPreview(null);setInspectionChannel(undefined);
  };
  return <div className="mc-first-run"><style>{CSS+CARD_CSS}</style>
    <header className="mc-setup-heading" ref={node=>{lock.header=node;}}>
      <div><span className="mc-setup-eyebrow">MINECRAFT · DSH</span><h1>Minecraft 助手</h1></div>
      {onBack&&!stopFailed&&<button type="button" onClick={onBack}>返回游戏</button>}
    </header>
    <div className="mc-launch">
      <div className="mc-launch-info">
        <strong role="status">{status}</strong>
        <span>{account} @ {server}</span>
        <span>角色卡 · {cardName}　{switchingCard||fields.newSession?'新建会话':changedIdentity?'按账号读取会话':original.hasSession?'延续原会话':'首次启动创建会话'}</span>
      </div>
      <div className="mc-launch-actions">
        {opening?<button type="button" disabled={busy} onClick={()=>{setConfirm('stop');reveal();}}>{stopFailed?'再次尝试停止':'停止并修改配置'}</button>:
          !stopping&&<>
            {!restart&&tab!=='updates'&&<button type="button" className="mc-setup-connect" disabled={startDisabled} onClick={start}>{startLabel}</button>}
            <button type="button" disabled={locked||!canSave} onClick={()=>action('save')}>仅保存配置</button>
            {dirty&&<button type="button" disabled={locked} onClick={()=>{setConfirm('discard');reveal();}}>撤销更改</button>}
          </>}
      </div>
    </div>
    {confirm==='stop'&&<div className="mc-setup-opening">
      <strong>结束本次游戏？</strong> 断开连接并停止自主行动，保留会话、角色卡和笔记。
      <button type="button" onClick={()=>setConfirm('')}>继续游玩</button>
      <button type="button" onClick={()=>action('stop')}>确认结束</button>
    </div>}
    {confirm==='discard'&&<div className="mc-setup-opening">
      撤销尚未保存的配置和皮肤。已写入卡库的卡片、记忆和笔记不受影响。
      <button type="button" onClick={()=>setConfirm('')}>继续编辑</button>
      <button type="button" onClick={discard}>确认撤销</button>
    </div>}
    {sessionError&&<div role="alert" className="mc-setup-error">{sessionError} <button type="button" onClick={onRefresh}>重新读取会话</button></div>}
    {loginUrl&&state.phase==='opening'&&<div className="mc-setup-footnote">若需要验证，请<a href={loginUrl} target="_blank" rel="noopener noreferrer">打开本机控制台完成微软登录</a>。</div>}
    {restart&&<p className="mc-hint" role="status">v{u.installedVersion} 已安装。请完全退出并重启 DSH 后再开始游戏。</p>}
    {!locked&&tab!=='updates'&&!canSave&&<p className="mc-hint">填好服务器地址和游戏账号就能保存配置。也可以先到「角色卡与记忆」创建或导入角色。</p>}
    {!opening&&tab!=='updates'&&missingModel&&<p className="mc-hint">启动前，请在 DSH 中选择主模型，或在「连接与目标」中指定模型。可以先保存配置。{onRefresh&&<button type="button" disabled={busy} onClick={onRefresh}>重新读取模型</button>}</p>}
    {opening&&!stopFailed&&<p className="mc-hint">可以查看记忆、导出角色卡或检查更新。要换角色或改设置，请先停止游戏。</p>}
    {switchingCard&&<p className="mc-hint" role="status">换卡会自动新建会话。原卡和原会话都保留，旧目标不会带过来。</p>}
    {changedIdentity&&<div className="mc-hint" role="status">已切换服务器或账号。保存时只带上你明确修改的项目，其他设置按目标账号读取。建议先仅保存，再核对角色和模型。
      {destination&&original.characterId&&state.characters?.some((c:any)=>c.id===original.characterId)&&
        <button type="button" disabled={locked} onClick={()=>selectCard(state.characters.find((c:any)=>c.id===original.characterId))}>沿用「{original.name}」的卡和记忆</button>}
    </div>}
    {fullError&&<p className="mc-setup-error" role="alert">{fullError}</p>}
    {sessionChoice&&!opening&&<button type="button" disabled={locked||!canSave} onClick={()=>action('save',{newSession:true})}>新建会话并保存，不连接游戏</button>}
    {sessionBusyError&&!opening&&<button type="button" disabled={startDisabled} onClick={()=>action('configure',{newSession:true})}>以新会话重新连接</button>}
    {notice&&<p className="mc-hint" role="status">{notice}</p>}
    <nav className="mc-setup-tabs" aria-label="Minecraft 配置分类">{tabs.map(([id,label])=>
      <button key={id} type="button" aria-pressed={tab===id} onClick={()=>changeTab(id)}>{label}{id==='updates'&&currentUpdate?.updateAvailable?<span aria-label="有新版本"> •</span>:null}</button>)}</nav>
    {tab==='notebook'?(saved&&!changedIdentity&&!switchingCard&&!stopFailed&&!stopping&&state.phase!=='opening'?
      <NotebookView onAction={onAction} identity={`${state.fields.address} · ${original.auth==='microsoft'?'微软账号':original.username}`} />:
      <p role="status">{opening||stopping?'请等待本次连接或结束操作完成。':'先保存目标服务器与账号的配置，再查看对应笔记。无需进入游戏。'}</p>):null}
    {tab==='persona'&&<CharacterCardPanel state={state} fields={fields} disabled={locked} pendingCard={pendingCard} onAction={onAction} onSelect={selectCard}/>}
    {tab==='updates'&&<section className="mc-update">
      <div className="mc-update-heading"><h2>DSH 插件 {u?.currentVersion||state.adapterVersion?'v'+(u?.currentVersion||state.adapterVersion):''}</h2>
        <button type="button" disabled={busy||stopping||!!u?.installing} onClick={()=>runUpdate('check')}>{busy?'处理中…':'检查更新'}</button></div>
      <p>检查更新不会断开游戏。安装前会核对版本和 SHA-256，保留当前配置、角色卡、记忆和笔记。</p>
      <label>更新通道<select disabled={busy||stopping||!!u?.installing} value={channel} onChange={e=>{if(opening||!saved){setInspectionChannel(e.target.value);setConfirm('');setNotice('');setError('');}else field('updateChannel')(e);}}><option value="prerelease">包含预览版（rc / stable，推荐）</option><option value="stable">仅正式稳定版</option></select></label>
      <small>{opening||!saved?'此选择仅用于本次检查。':'切换通道后请重新检查。要作为默认通道，请保存配置。'}</small>
      {currentUpdate?.error?<p className="mc-setup-error" role="alert">{currentUpdate.error}</p>:currentUpdate?.checkedAt&&!currentUpdate.updateAvailable&&!restart?
        <p role="status">当前通道暂无更高版本。上次检查于 {new Date(currentUpdate.checkedAt).toLocaleString()}。</p>:null}
      {currentUpdate?.updateAvailable&&<div className="mc-setup-opening">
        <strong>可用版本 v{currentUpdate.latest.version}</strong>
        {currentUpdate.latest.notes&&<p style={{whiteSpace:'pre-wrap'}}>{currentUpdate.latest.notes.slice(0,500)}</p>}
        {currentUpdate.manualCommand&&currentUpdate.downloadedPath?<div>
          <p role="status">安装包已校验。{currentUpdate.manualCommand}</p>
          <label>安装包路径<input readOnly value={currentUpdate.downloadedPath} onFocus={e=>e.target.select()}/></label>
          <button type="button" onClick={copyPath}>复制安装包路径</button></div>:
          <>{opening?<p>先停止游戏，再安装更新。</p>:installDirty?<p>安装前，请先保存或撤销配置更改。</p>:null}
            {confirm===installKey&&canInstall?<>
              <p>{currentUpdate.canAutoInstall?'将安装此版本。部分宿主需要重启 DSH 才能生效。':'将下载并校验安装包，随后需在 DSH 内手动安装。'}</p>
              <button type="button" onClick={()=>setConfirm('')}>取消</button>
              <button type="button" onClick={()=>runUpdate('install')}>确认{currentUpdate.canAutoInstall?'安装':'下载'} v{currentUpdate.latest.version}</button>
            </>:<button type="button" disabled={!canInstall} className="mc-setup-connect" onClick={()=>setConfirm(installKey)}>{currentUpdate.canAutoInstall?'安装更新':'下载并校验'}</button>}
          </>}
      </div>}
      <fieldset disabled={locked||!saved}>
        <h2>自动更新</h2>
        <label className="mc-toggle"><input type="checkbox" checked={fields.autoCheckUpdates} onChange={field('autoCheckUpdates')}/><span><strong>启动时自动检查 GitHub 更新</strong><small>默认开启；后台轻量检查新版本，不自动重连游戏。</small></span></label>
        <label className="mc-toggle"><input type="checkbox" checked={fields.autoInstallUpdates} onChange={field('autoInstallUpdates')}/><span><strong>空闲时自动安装更新</strong><small>默认关闭；仅在未连接游戏且 DSH 支持插件管理器热更新时自动下载、校验 SHA-256 并安装。</small></span></label>
      </fieldset>
      {!saved&&<small>首次保存配置后可设置自动更新。</small>}
    </section>}
    {tab!=='notebook'&&tab!=='updates'&&
    <form onSubmit={e=>{e.preventDefault();if(tab==='connection')void start();}}><fieldset disabled={locked}>
      {tab==='connection'&&<>
        <label>服务器地址<input required value={fields.address} onChange={field('address')} placeholder="mc.example.com:25565" maxLength={300}/></label>
        <div className="mc-setup-row"><label>登录方式<select value={fields.auth} onChange={field('auth')}><option value="offline">离线身份</option><option value="microsoft">微软正版</option></select></label><label>{fields.auth==='microsoft'?'正版账号标识':'游戏角色名'}<input required value={fields.username} onChange={field('username')} maxLength={fields.auth==='microsoft'?254:16} autoComplete="off" placeholder="游戏账号，与角色显示名分开"/></label></div>
        <div className="mc-card-shortcut"><span>角色卡 · <strong>{cardName}</strong>{activeCard?'　'+(activeCard.memoryCount??0)+' 条长期记忆':''}</span>
          <button type="button" onClick={()=>changeTab('persona')}>选择或创建角色卡</button></div>
        <div className="mc-setup-row">
          <label>服务器资料包<select value={fields.serverMode} onChange={field('serverMode')}>
            <option value="auto">自动识别 · {pack==='qiandengji'?'千灯纪':'普通生存'}</option>
            <option value="none">普通生存</option><option value="qiandengji">千灯纪</option>
          </select></label>
          <label>游玩方式<select value={fields.goalMode} onChange={field('goalMode')}>
            <option value="server">自主游玩</option><option value="custom">自定义目标</option><option value="manual">不新建目标</option>
          </select></label>
        </div>
        {automatic?<div className="mc-setup-model"><strong>{pack==='qiandengji'?'千灯纪 · RPG 成长、社交与探索':'生存冒险 · 通关末地'}</strong>
          <small>{objectives[pack]}</small></div>:fields.goalMode==='manual'?
          <small>首次连接时等待指令。重连时保留原会话的任务状态。</small>:null}
        <label>自定义目标<textarea required={fields.goalMode==='custom'} value={fields.goalMode==='custom'?fields.goal:''}
          placeholder="输入后切换为自定义任务，默认完成后结束" onChange={field('goal')} rows={2} maxLength={3000}/></label>
        {pack==='qiandengji'&&<small>使用填写的已有游戏账号。千灯纪别名或镜像服请手动选资料包，登录需服务端确认。</small>}
        {original.hasSession&&!changedIdentity&&!fields.newSession&&<small>原会话的活动目标会保留。要改用新的游玩目标，可勾选「新建会话」并保留笔记。</small>}
        <div className="mc-setup-model"><span>系统 2 主模型</span><strong>{sys2Summary}</strong><small>系统 1 · {sys1Summary}</small></div>
        <details><summary>协议与服务器登录密码</summary><label>Java 协议版本 <small>默认自动识别服务器</small><input value={fields.version} onChange={field('version')} placeholder="auto，例如 1.21.11" maxLength={32}/></label>
          <label>服务器 /login 密码 <small>普通服务器留空</small><input type="password" value={password} onChange={e=>setPassword(e.target.value)} maxLength={128} autoComplete="current-password" placeholder={!changedIdentity&&state.fields?.hasLoginPassword?'已保存，留空沿用':'仅明确要求 /login 时填写'}/></label><small>未配置时不发送登录或注册命令。密码仅保存到当前 profile 的私有文件。</small>
          <p className="mc-setup-footnote"><a href="https://github.com/jcs130/dsh-minecraft-agent/blob/main/docs/qiandengji-invitation.md" target="_blank" rel="noopener noreferrer">可选：千灯纪邀请接入</a></p></details>
        <h2>启动与自主行动</h2>
        <label className="mc-toggle"><input type="checkbox" disabled={fields.goalMode==='manual'} checked={fields.continuousAutonomy} onChange={field('continuousAutonomy')}/><span><strong>持续自主运行</strong><small>自主游玩默认开启。完成阶段后继续选择下一步。自定义目标默认按有限任务运行。</small></span></label>
        <label className="mc-toggle"><input type="checkbox" disabled={!fields.continuousAutonomy} checked={fields.continuousAutonomy && fields.autonomousWake} onChange={field('autonomousWake')}/><span><strong>空闲时自主唤醒</strong><small>需先开启持续自主运行并设置目标。空闲时提醒当前会话检查目标，暂停、断开或目标结束后停止。</small></span></label>
        <label>同行玩家账号<input type="text" value={changedIdentity||changingCompanionCard?'':fields.companionAccounts}
          disabled={!fields.continuousAutonomy||fields.managedGoals||changedIdentity||changingCompanionCard}
          maxLength={1024} onChange={field('companionAccounts')} placeholder="留空关闭。多个账号用逗号分开"/></label>
        <small>{changedIdentity||changingCompanionCard?'先保存切换，再确认新账号的同行名单。':'仅限当前账号和角色卡。核心支持时，依据亲眼所见的附近玩家决定是否交流或同行。不会自动同意邀请。'}</small>
        {pack==='qiandengji'&&<label className="mc-toggle"><input type="checkbox"
          disabled={!canReply} checked={canReply&&fields.partyReplies} onChange={field('partyReplies')}/>
          <span><strong>允许回复正式集结</strong>仅在核心支持、两名队员在线且对方在名单内时，可自主回应一次。未确认送达不重发。旧核心只查队伍。</span></label>}
        <label>游戏上下文上限<select value={fields.contextTokenLimit} onChange={field('contextTokenLimit')}>
          <option value={0}>跟随模型</option><option value={131072}>128K</option>
          <option value={65536}>64K</option><option value={32768}>32K</option></select></label>
        <small>上限只作用于当前游戏会话，模型支持的长度更小时按较小值使用。不会改动推理服务和其他会话。</small>
        <label className="mc-toggle"><input type="checkbox" checked={fields.autoConnectOnStartup} onChange={field('autoConnectOnStartup')}/><span><strong>启动 DSH 时自动连接游戏</strong><small>默认关闭，打开 DSH 时不会直接进服；开启后才会在启动时自动连接。</small></span></label>
        <label className="mc-toggle"><input type="checkbox" checked={fields.managedGoals} disabled={(automatic||pack==='qiandengji'||!state.managedGoalsAvailable)&&!fields.managedGoals} onChange={field('managedGoals')}/><span><strong>启用托管任务</strong><small>{automatic||pack==='qiandengji'?'自主游玩由当前会话驱动。托管派工可在普通服选择自定义目标或不新建目标后开启。':state.managedGoalsAvailable?'沿用当前游戏账号和 DSH 默认模型。连接后，在 Minecraft 会话中说「把走到橡树旁交给托管任务，到了告诉我」。':'开启需安装包含托管核心的插件包。'}</small></span></label>
        <h2>会话</h2>
        <label className="mc-toggle"><input type="checkbox" checked={switchingCard||fields.newSession} disabled={switchingCard} onChange={field('newSession')}/><span><strong>新建会话</strong><small>不继承旧会话目标与对话，保留角色、皮肤、账号和服务器笔记。正常保存与重连沿用会话；要重做已完成的同一目标，可勾选此项。</small></span></label>
        {original.hasSession&&!changedIdentity&&!switchingCard&&<button type="button" disabled={locked} onClick={()=>setConfirm('reset')}>重置会话并保存配置</button>}
        {confirm==='reset'&&<div className="mc-setup-opening">将另开会话，保留角色卡、笔记和旧会话。当前填写的目标会在下次启动时使用。
          <button type="button" onClick={()=>setConfirm('')}>取消</button>
          <button type="button" onClick={()=>action('save',{newSession:true})}>确认新建并保存</button>
        </div>}
        <details><summary>高级：为本角色单独选择系统 2 模型（默认沿用 DSH 配置）</summary>
          <label>系统 2 主模型（LLM）<select value={dshRouteValue} onChange={e=>{const raw=e.target.value;if(!raw){updateFields({mainModelProvider:'',mainModelId:''});return;}const idx=raw.indexOf('\n');updateFields({mainModelProvider:raw.slice(0,idx),mainModelId:raw.slice(idx+1)});}}>
            <option value="">沿用当前 DSH 默认模型（推荐）</option>
            {hasSavedDshRoute&&<option value={dshRouteValue}>{fields.mainModelProvider} / {fields.mainModelId}</option>}
            {dshModelList.map((m:any)=><option key={`${m.provider}\n${m.model}`} value={`${m.provider}\n${m.model}`}>{m.providerLabel} / {m.modelLabel}</option>)}
          </select><small>所有 DSH 文本推理 / 规划模型均作为系统 2 运行；留空则始终跟随你在 DSH 顶部切换的模型。</small></label>
          <div className="mc-setup-row">
            <label>手动 Provider ID<input value={fields.mainModelProvider} onChange={field('mainModelProvider')} maxLength={120} placeholder="留空则沿用默认"/></label>
            <label>手动 Model ID<input value={fields.mainModelId} onChange={field('mainModelId')} maxLength={200} placeholder="留空则沿用默认"/></label>
          </div>
        </details>
      </>}
      {tab==='perception'&&<>
        <label className="mc-toggle"><input type="checkbox" checked={fields.listenPublicChat} onChange={field('listenPublicChat')}/><span><strong>接收公屏聊天并判断是否回应</strong><small>默认开启。Agent 自行判断相关性，可在公屏 @人交流；关闭后仍会接收点名、私聊和危险消息。</small></span></label>
        <label className="mc-toggle"><input type="checkbox" checked={fields.mineralVision} onChange={field('mineralVision')}/><span><strong>矿物透视查询</strong><small>默认关闭。开启仅允许查询已加载、32 格内的遮挡矿物；不改变画面，也不放宽行动权限。关闭时依靠实际发现与笔记。</small></span></label>
        <label className="mc-toggle"><input type="checkbox" checked={fields.viewerEnabled} onChange={field('viewerEnabled')}/><span><strong>启用网页游戏画面</strong><small>关闭后仍可连接、执行任务并查看决策。</small></span></label>
        <p className="mc-setup-footnote">进入画面后，在「画质与特效」中分别关闭粒子、波纹／光环／技能提示、雨雪和动态阴影；即时生效并保存在当前浏览器。</p>
        <label>游戏工具集<select value={fields.toolProfile} onChange={field('toolProfile')}><option value="lean">简洁目录 · 按需读取帮助</option><option value="full">完整目录</option></select></label><p className="mc-setup-footnote">实体视线、未加载区域和身体动作的安全检查保持生效。矿透开关不提供完整矿脉真值。</p>
        <h2 style={{fontSize:16,marginTop:20}}>系统 1 专用决策模型（可选，如 Jev）</h2>
        <label>系统 1 状态<select value={fields.system1Mode} onChange={field('system1Mode')}>
          <option value="off">未启用（默认：检索用向量，规划全部由系统 2 LLM 负责）</option>
          <option value="custom">启用 Jev / 专用快决策端点</option>
        </select><small>系统 1 为 Jev 这类专用快速裁决模型；普通 DSH 用户没有也完全不影响，默认用本地向量检索 + 系统 2 推理。</small></label>
        {fields.system1Mode==='custom'&&<>
          <label>决策端点协议<select value={fields.system1Protocol} onChange={field('system1Protocol')}>
            <option value="native">Jev / 本地原生快决策协议 (native)</option>
            <option value="openai-chat">兼容 Chat Completions (/chat/completions)</option>
            <option value="openai-responses">兼容 Responses (/responses)</option>
          </select></label>
          <label>决策端点 URL<input value={fields.system1Endpoint} onChange={field('system1Endpoint')} maxLength={1000} placeholder={fields.system1Protocol==='native'?'http://127.0.0.1:8000/v1/systemone':fields.system1Protocol==='openai-responses'?'https://api.example.com/v1/responses':'https://api.example.com/v1/chat/completions'}/></label>
          <div className="mc-setup-row">
            <label>决策模型名<input value={fields.system1Model} onChange={field('system1Model')} maxLength={200} placeholder={fields.system1Protocol==='native'?'StartLux-Decision-v1.1-2B-Instant':'jev-latest'}/></label>
            <label>API Key 环境变量名<input value={fields.system1ApiKeyEnv} onChange={field('system1ApiKeyEnv')} maxLength={120} placeholder="可选，如 MC_DECIDER_KEY"/></label>
          </div>
          <small>仅读取本机环境变量中的密钥引用，密钥明文不会写入配置文件。</small>
          <details><summary>系统 1 高级参数</summary>
            <div className="mc-setup-row">
              <label>快决策超时（毫秒，200–5000）<input type="number" min={200} max={5000} value={fields.system1TimeoutMs} onChange={e=>updateFields({system1TimeoutMs:e.target.value===''?'':Number(e.target.value)})}/></label>
              <label>战斗战术快决模式<select value={fields.system1CombatMode} onChange={field('system1CombatMode')}><option value="off">关闭</option><option value="shadow">影子模式（仅观测记录）</option><option value="act">实战接管（高频闪避/格挡）</option></select></label>
            </div>
          </details>
        </>}
      </>}
      {tab==='persona'&&<>
        {cardPreview?.failed&&cardPreview.id===fields.characterId&&<p role="alert">皮肤预览暂不可用，未替换原皮肤。</p>}
        <h2>角色资料与皮肤</h2>
        <p>修改后需保存配置。共用这张卡的账号将在下次启动时使用新资料。</p>
        <label>角色预设</label><div className="mc-preset-grid"><button type="button" aria-pressed={fields.personaPreset==='custom'} onClick={()=>choose('custom')}>自定义</button>{state.personaPresets?.map((p:any)=><button key={p.id} type="button" title={p.description} aria-pressed={fields.personaPreset===p.id} onClick={()=>choose(p.id)}>{p.name}</button>)}</div>
        <label>显示名称<input value={fields.name} onChange={field('name')} placeholder="默认使用游戏角色名" maxLength={80}/></label>
        <label>性格与说话方式<textarea value={fields.personality} onChange={field('personality')} rows={5} maxLength={12000} placeholder="例如：好奇、谨慎，喜欢记录发现，习惯简短交流。"/></label>
        <label>背景故事<textarea value={fields.backstory} onChange={field('backstory')} rows={3} maxLength={12000}/><small>角色设定不代表已经发生的游戏经历，也不授予技能或权限。</small></label>
        <label>初始记忆与偏好<textarea value={fields.initialMemory} onChange={field('initialMemory')} rows={3} maxLength={6000} placeholder="例如：喜欢探索洞穴；遇到新矿点要记下来。"/><small>这是主人提供的背景记忆；矿点、路线等现场记录请放到服务器笔记。</small></label>
        <div className="mc-skin-row">{preview&&<img className="mc-skin-preview" src={preview} alt="所选 PNG 皮肤纹理"/>}<div><label>上传角色皮肤<input type="file" accept="image/png" onChange={upload}/><small>64×64 或 64×32 PNG，最大 256 KiB。</small></label><label>手臂模型<select value={fields.skinModel} onChange={field('skinModel')}><option value="classic">宽臂</option><option value="slim">细臂</option></select></label><label className="mc-toggle"><input type="checkbox" checked={fields.useLocalSkin} onChange={field('useLocalSkin')}/><span>使用本地预览皮肤</span></label></div></div>
        <small>本地皮肤只影响本人网页画面；其他玩家所见由服务器或正版账号皮肤决定，不自动发送换肤命令。</small>
        <label className="mc-toggle"><input type="checkbox" checked={fields.serverSkins!==false} onChange={field('serverSkins')}/><span><strong>同步服务端玩家皮肤</strong><small>默认开启。读取原版玩家资料，按 UUID 同步皮肤和手臂模型；本人本地皮肤优先。离线服没有提供皮肤资料时使用默认外观，不凭名字猜测。</small></span></label>
      </>}
      {tab==='plugins'&&<>
        <label>DSH 能力预设<select value={fields.dshPreset} onChange={field('dshPreset')}><option value="">仅 Minecraft 能力</option>{state.dshPresets?.map((p:any)=><option key={p.id} value={p.id} disabled={p.broken}>{p.name}{p.broken?'（不可用）':''}</option>)}</select></label>
        <p>复用已安装的记忆、搜索等 DSH 插件：先在 DSH 中组合成 Agent 能力预设，再在这里选择。</p><small>仅列出当前 DSH 已声明的预设，不安装插件，不修改全局配置。</small>
        {state.fields?.hasSession&&fields.dshPreset!==state.fields.dshPreset&&<p role="status">更换能力预设需要在「连接与目标」中勾选新建会话；旧会话和游戏笔记保留，旧任务不会自动重放。</p>}
        {state.dshPresets?.find((p:any)=>p.id===fields.dshPreset)?.description&&<p>{state.dshPresets.find((p:any)=>p.id===fields.dshPreset).description}</p>}
        <h2 style={{fontSize:16,marginTop:24}}>MineDojo 外部知识库</h2>
        <label>本地索引路径<input value={fields.minedojoIndexFile} onChange={field('minedojoIndexFile')} maxLength={2000} placeholder="例如 D:/datasets/minedojo/wiki.sqlite"/><small>可留空。先按说明单独准备历史 Wiki 索引，不把资料写入个人记忆，也不在安装或游戏时自动下载。</small></label>
        <label>本地检索方式<select value={fields.minedojoRetrieval} onChange={field('minedojoRetrieval')}><option value="hybrid">关键词 + CPU 词元向量（默认）</option><option value="lexical">全文关键词</option><option value="local-vector">CPU 词元向量</option></select><small>CPU 词元向量是词面相似度，不是神经语义模型。需要神经 embeddings 时按核心说明显式配置。</small></label>
        <button type="button" disabled={busy||!state.fields?.minedojoIndexFile} onClick={checkReferences}>检查已保存的索引</button>
        <small>先仅保存配置，再检查；不必连接游戏或配置模型。<a href="https://github.com/jcs130/minecraft-ai-friend/blob/main/packages/agent-mc-world/docs/minedojo-knowledge.md" target="_blank" rel="noopener noreferrer">索引准备与 Agent 使用说明</a></small>
        {referenceInfo&&<p role="status">{referenceInfo.status==='ready'?`索引可读：${referenceInfo.index.pages} 页，${referenceInfo.index.chunks} 个片段。历史资料版本仍需核对。`:'索引未配置或状态未确认。原版知识仍可用。'}</p>}
        <label style={{marginTop:20}}>内置服务器笔记检索<select value={fields.notebookMode} onChange={field('notebookMode')}><option value="local-vector">离线 CPU 词元向量 + 关键词</option><option value="local">仅关键词</option><option value="vector">自定义 embeddings 语义向量</option></select><small>本地笔记始终保留。内置 CPU 向量不下载模型，计算词元相似度，不冒充神经语义模型。</small></label>
        {fields.notebookMode==='vector'&&<><label>Embeddings 完整地址<input value={fields.embeddingEndpoint} onChange={field('embeddingEndpoint')} maxLength={1000} placeholder="http://127.0.0.1:端口/v1/embeddings"/></label><label>向量模型<input value={fields.embeddingModel} onChange={field('embeddingModel')} maxLength={200}/></label><label>密钥环境变量名<input value={fields.embeddingKeyEnv} onChange={field('embeddingKeyEnv')} maxLength={120} placeholder="可留空；不填写密钥本身"/></label><small>仅在显式记录、同步和查询笔记时调用该服务；故障回退关键词并报告。HTTPS 或本机回环的 /embeddings 地址同时用于技能、帮助与经验的统一检索重排。</small></>}
      </>}
    </fieldset></form>}
    <p className="mc-setup-footnote">登录凭据留在本机。普通聊天默认发到公屏，实际入服以认证和世界就绪为准。</p>
  </div>;
}
const CSS=`.mc-first-run{max-width:852px;container-type:inline-size;overflow-wrap:anywhere;margin:auto;padding:26px 28px;color:#dcebe5;font:13px/1.6 system-ui,"Microsoft YaHei",sans-serif}.mc-first-run *{box-sizing:border-box}.mc-first-run h1{margin:5px 0 8px;font-size:23px}.mc-first-run p{color:#aab9b0;margin:8px 0 16px}.mc-first-run label{display:flex;min-width:0;flex-direction:column;gap:5px;margin-bottom:14px;font-size:12px}.mc-first-run input,.mc-first-run select,.mc-first-run textarea{width:100%;min-width:0;border:1px solid #40564a;border-radius:7px;padding:8px 10px;background:#18231d;color:#e6f0e9;font:inherit}.mc-first-run :focus-visible{outline:2px solid #91c6a7;outline-offset:2px}.mc-first-run small{display:block;font-size:11px;color:#96aa9e;font-weight:normal}.mc-first-run button{border:1px solid #40564a;border-radius:7px;padding:7px 11px;background:#1d2b23;color:#dcebe5;font:inherit;cursor:pointer}.mc-first-run button:disabled{opacity:.5;cursor:default}.mc-first-run button[aria-pressed=true]{background:#315b46;border-color:#91c6a7}.mc-first-run fieldset{margin:0;padding:0;border:0;min-width:0}.mc-setup-heading,.mc-setup-row,.mc-setup-actions,.mc-skin-row{display:flex;gap:14px;align-items:flex-start}.mc-setup-heading{justify-content:space-between;align-items:center}.mc-setup-eyebrow{font-size:10px;letter-spacing:2px;color:#91c6a7}.mc-setup-model{border-left:3px solid #91c6a7;background:#18231d;border-radius:6px;padding:10px 13px;margin:16px 0;display:flex;flex-direction:column;overflow-wrap:anywhere}.mc-setup-model>span{font-size:10px;color:#91c6a7}.mc-setup-tabs{display:flex;gap:5px;flex-wrap:wrap;padding:0 0 16px;margin-bottom:8px;border-bottom:1px solid #35463b}.mc-setup-tabs button{font-size:12px;flex:1;white-space:nowrap}.mc-first-run .mc-toggle{flex-direction:row;align-items:flex-start;gap:10px;border:1px solid #35463b;padding:12px;border-radius:8px}.mc-first-run .mc-toggle input{width:16px;height:16px;flex:none;margin-top:3px}.mc-preset-grid{display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin-bottom:16px}.mc-skin-preview{width:112px;height:112px;object-fit:contain;image-rendering:pixelated;border:1px solid #40564a;background:#27342b}.mc-skin-row>div{flex:1;min-width:0}.mc-first-run details{border-top:1px solid #35463b;padding:10px 0 15px}.mc-first-run summary{cursor:pointer;margin-bottom:12px;font-size:12px}.mc-setup-actions{margin-top:20px;align-items:stretch}.mc-setup-actions button{flex:1}.mc-first-run .mc-setup-connect{background:#9bd0af;color:#14261b;font-weight:600}.mc-first-run .mc-setup-footnote{font-size:10px;margin:12px 0;color:#91a89a}.mc-setup-footnote a{color:#a7dbbd}.mc-first-run .mc-setup-error{color:#f1b6ac}.mc-setup-opening{padding:12px;border:1px solid #40564a;border-radius:8px;margin-bottom:16px}.mc-setup-opening button{margin:8px 8px 0 0}@container(max-width:550px){.mc-first-run{padding:20px 14px}.mc-setup-row{flex-direction:column;align-items:stretch;gap:0}.mc-setup-tabs button{flex:1 0 30%;padding:8px 2px}.mc-first-run h1{font-size:21px}.mc-skin-preview{width:80px;height:80px}.mc-setup-actions{flex-direction:column;gap:8px}}
.mc-first-run{box-sizing:border-box;padding:18px clamp(12px,3vw,28px) 32px}
.mc-first-run h2{font-size:15px;margin:17px 0 10px}
.mc-setup-row>label{flex:1}.mc-first-run button:not(:disabled):hover{border-color:#9bd0af}
.mc-first-run .mc-launch,.mc-card-shortcut,.mc-update-heading,.mc-launch-actions{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px}
.mc-first-run .mc-launch{border:1px solid #3b5749;border-radius:11px;background:#17251f;padding:14px;margin:10px 0}
.mc-launch-info{min-width:0;flex:1 1 232px;display:grid;gap:2px;font-size:12px;color:#bfcdc4}
.mc-launch-info strong{font-size:14px;color:#a9dfbf}
.mc-launch-actions{justify-content:flex-start}.mc-launch-actions button{white-space:nowrap}
.mc-first-run .mc-hint{margin:12px 0;color:#c3d0cc}.mc-hint button{margin:5px}
.mc-first-run .mc-setup-error{background:#322324;border-radius:8px;padding:11px}
.mc-setup-tabs{margin-top:17px;row-gap:6px}
.mc-card-shortcut{background:#19212a;border-radius:8px;padding:9px 12px;margin:2px 0 14px}
.mc-update-heading h2{margin:0}.mc-update .mc-setup-opening{margin-top:12px}
.mc-first-run fieldset:disabled :is(input,select,textarea){opacity:.68}
@media(min-height:640px){@container(min-width:600px){.mc-first-run .mc-launch{position:sticky;top:0;z-index:2}.mc-first-run :focus{scroll-margin-top:132px}}}
.mc-first-run .mc-setup-footnote{font-size:12px}.mc-first-run small{line-height:1.6}.mc-first-run .mc-card-actions button:last-of-type:not(:only-of-type):not(:disabled){border-color:#80574b;color:#ffc3ac}
@container(max-width:550px){.mc-setup-row>label{flex:auto}.mc-launch-actions{width:100%}.mc-launch-actions button{flex:auto;padding:8px 6px}.mc-preset-grid{grid-template-columns:repeat(2,1fr)}}
`;
