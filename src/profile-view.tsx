import {useState,useEffect} from 'react';
import {NotebookView} from './notebook-view';
import {CharacterCardPanel,CARD_CSS} from './character-card-view';
const defaults={address:'',username:'',auth:'offline',version:'auto',name:'',goal:'',personaPreset:'custom',personality:'',backstory:'',initialMemory:'',continuousAutonomy:false,autonomousWake:false,autoConnectOnStartup:false,managedGoals:false,mineralVision:false,viewerEnabled:true,listenPublicChat:true,toolProfile:'lean',skinModel:'classic',useLocalSkin:false,notebookMode:'local-vector',minedojoIndexFile:'',minedojoRetrieval:'hybrid',embeddingEndpoint:'',embeddingModel:'',embeddingKeyEnv:'',dshPreset:'',newSession:false,characterId:'',mainModelProvider:'',mainModelId:'',system1Mode:'off',system1Protocol:'native',system1Endpoint:'',system1Model:'',system1ApiKeyEnv:'',system1TimeoutMs:2000,system1CombatMode:'shadow',autoCheckUpdates:true,autoInstallUpdates:false,updateChannel:'prerelease'};
const tabs=[['connection','连接'],['perception','感知与工具'],['persona','角色与皮肤'],['notebook','服务器笔记'],['plugins','DSH 插件']];
const identityFields = ['address', 'auth', 'username'];
function identityAddress(address: string) {
  return address.trim().toLowerCase().replace(/:25565$/, '').replace(/^\[(.*)\]$/, '$1');
}
export function QuickSetupView({state,onAction,onBack}: {state:any;onAction:(action:string,config?:any)=>Promise<any>;onBack?:()=>void}) {
  const [fields,setFields]=useState<any>(()=>({...defaults,...state.fields}));
  const [editedFields, setEditedFields] = useState(() => new Set<string>());
  const [tab,setTab]=useState('connection'),[password,setPassword]=useState(''),[skin,setSkin]=useState<string>();
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
  const [referenceInfo,setReferenceInfo]=useState<any>();
  const [updateInfo,setUpdateInfo]=useState<any>(state.update??null);
  const opening=state.phase==='opening'||state.phase==='enabled';
  useEffect(()=>{
    if(state.fields&&editedFields.size===0)setFields({...defaults,...state.fields});
  },[state.fields]);
  useEffect(()=>{
    if(state.update)setUpdateInfo(state.update);
  },[state.update]);
  const updateFields = (patch: Record<string, unknown>) => {
    setFields((value: any) => ({ ...value, ...patch }));
    setEditedFields(value => new Set([...value, ...Object.keys(patch)]));
  };
  const field=(key:string)=>(e:any)=>updateFields({[key]:e.target.type==='checkbox'?e.target.checked:e.target.value});
  const action=async(kind:string,overrides:any={})=>{if(busy)return;setBusy(true);setError('');setNotice('');
    const newSession=overrides.newSession??fields.newSession;
    const original = { ...defaults, ...state.fields };
    const changedIdentity = state.fields && (identityAddress(fields.address) !== identityAddress(original.address)
      || fields.auth !== original.auth || fields.username.trim() !== original.username.trim());
    // When returning to another account, carry the owner's edits only. The host
    // can load that account's saved preferences for the omitted fields.
    const draft = changedIdentity ? Object.fromEntries([...new Set([...identityFields, ...editedFields])]
      .map(key => [key, fields[key]])) : fields;
    try { const value=await onAction(kind,kind==='save'||kind==='configure'?{...draft,...overrides,...password?{loginPassword:password}:{},...skin?{skinPngBase64:skin}:{}}:undefined);
      if (value?.fields) { setFields({ ...defaults, ...value.fields }); setEditedFields(new Set()); }
      if(kind==='save')setNotice(newSession?'新会话已准备，当前会话的目标不再占位。旧会话、角色和服务器笔记已保留；尚未连接游戏。':'已保存，尚未连接游戏。');setSkin(undefined);
    }catch(e:any){setError(e.message||'操作未确认，请重试。');if(!fields.address||!fields.username)setTab('connection');}
    finally{setPassword('');setBusy(false);}};
  const upload=async(e:any)=>{const file=e.target.files?.[0];if(!file)return;setError('');
    try{if(file.size>256*1024||file.type!=='image/png')throw Error('请选择最大 256 KiB 的 PNG 皮肤。');
      const data=await new Promise<string>((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(String(r.result));r.onerror=reject;r.readAsDataURL(file);});
      const image=await createImageBitmap(file);const valid=image.width===64&&(image.height===64||image.height===32);image.close();
      if(!valid)throw Error('请选择 64×64 或 64×32 PNG。');setSkin(data.split(',')[1]);updateFields({useLocalSkin:true});
    }catch(e:any){setError(e.message||'无法读取皮肤。');}finally{e.target.value='';}};
  const choose=(id:string)=>{const p=state.personaPresets?.find((p:any)=>p.id===id);updateFields({personaPreset:id,...p?{name:p.name,personality:p.personality,backstory:p.backstory}:{}});};
  const selectCard=(card:any|null)=>updateFields(card?{characterId:card.id,name:card.name,personaPreset:card.personaPreset,personality:card.personality,
    backstory:card.backstory,initialMemory:card.initialMemory,skinModel:card.skinModel}:{characterId:'new',name:'',personaPreset:'custom',personality:'',backstory:'',initialMemory:''});
  const switchingCard=!!state.fields?.hasSession&&!!state.fields?.characterId&&!!fields.characterId&&fields.characterId!==state.fields.characterId;
  const checkReferences=async()=>{if(busy)return;setBusy(true);setError('');setReferenceInfo(undefined);
    try{setReferenceInfo(await onAction('knowledge',{action:'help'}));}catch{setError('索引检查未通过。请先保存配置，核对索引文件与版本；不影响原版知识和服务器笔记。');}finally{setBusy(false);}};
  const runUpdate=async(op:'check'|'install')=>{if(busy)return;setBusy(true);setError('');setNotice('');
    try{
      const res=await onAction('update',{op});
      const u=res?.update??res;
      if(u){
        setUpdateInfo(u);
        if(op==='check'&&!u.error&&!u.updateAvailable)setNotice(`当前已是最新版本（v${u.currentVersion}）。`);
        if(u.phase==='applied')setNotice(`已更新至 v${u.installedVersion} 并完成热重载。`);
        if(u.phase==='restart-required')setNotice(`新版本 v${u.installedVersion} 已下载并安装，完全退出并重启 DSH 后生效。`);
        if(u.phase==='manual-required')setNotice('新版本安装包已下载并校验 SHA-256，当前安装模式需手动执行下方更新命令。');
      }
    }catch(e:any){setError(e.message||'更新操作失败，请重试。');}
    finally{setBusy(false);}};
  const preview=skin?'data:image/png;base64,'+skin:state.skinPreview;
  const currentUpdate=updateInfo??state.update;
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
  return <div className="mc-first-run"><style>{CSS+CARD_CSS}</style>
    <div className="mc-setup-heading"><div><span className="mc-setup-eyebrow">MINECRAFT × DSH</span><h1>角色、世界与随身笔记</h1></div>{onBack&&<button type="button" onClick={onBack}>返回游戏</button>}</div>
    <p>简单连接，按自己的方式生活。笔记随服务器和角色保存，不依赖透视。</p>
    <div className="mc-setup-model"><span>系统 2 主模型（DSH LLM）</span><strong>{sys2Summary}</strong><small>系统 1（Jev 决策模型）：{sys1Summary} · 安装、配置与本地笔记不发起游戏推理。</small></div>
    {currentUpdate?.updateAvailable&&<div className="mc-setup-opening" role="status"><strong>发现插件新版本 v{currentUpdate.latest?.version}</strong><span>（当前 v{currentUpdate.currentVersion}）可进入「DSH 插件」查看说明或一键升级。</span><button type="button" disabled={busy} onClick={()=>runUpdate('install')}>立即更新</button></div>}
    <nav className="mc-setup-tabs" aria-label="Minecraft 配置分类">{tabs.map(([id,label])=><button key={id} type="button" aria-pressed={tab===id} onClick={()=>setTab(id)}>{label}</button>)}</nav>
    {opening&&<div className="mc-setup-opening" role="status"><strong>{state.phase==='opening'?'正在载入 Agent…':'角色已启用'}</strong><span> 笔记可直接使用；修改角色和连接设置前先停止。</span><button type="button" disabled={busy} onClick={()=>action('stop')}>停止并修改配置</button></div>}
    {!opening&&state.phase==='configured'&&state.fields&&<div className="mc-setup-opening" role="status"><strong>已保存配置（启动 DSH 默认不自动连服）</strong><span> 点击即可启动当前配置并连接游戏，或先在下方调整设置。</span><button type="button" className="mc-setup-connect" disabled={busy||!hasMainModel} onClick={()=>action('connect')}>连接游戏</button></div>}
    {tab==='notebook'?state.fields?<NotebookView onAction={onAction} identity={`${state.fields.address} · ${state.fields.username}`} />:<p role="status">先填写服务器与角色并保存，就可以使用离线笔记，不必先连接游戏。</p>:
    <form onSubmit={e=>{e.preventDefault();void action('configure');}}><fieldset disabled={busy||opening}>
      {tab==='connection'&&<>
        <label className="mc-toggle"><input type="checkbox" checked={fields.continuousAutonomy} onChange={field('continuousAutonomy')}/><span><strong>持续自主运行</strong><small>默认关闭，使用有限预算。开启后围绕已授权目标持续规划与行动，直到你暂停、断开或结束目标。</small></span></label>
        <label className="mc-toggle"><input type="checkbox" disabled={!fields.continuousAutonomy} checked={fields.continuousAutonomy && fields.autonomousWake} onChange={field('autonomousWake')}/><span><strong>空闲时自主唤醒</strong><small>需先开启持续自主运行并设置目标。空闲时提醒当前会话检查目标，暂停、断开或目标结束后停止。</small></span></label>
        <label className="mc-toggle"><input type="checkbox" checked={fields.autoConnectOnStartup} onChange={field('autoConnectOnStartup')}/><span><strong>启动 DSH 时自动连接游戏</strong><small>默认关闭，打开 DSH 时不会直接进服；开启后才会在启动时自动连接。</small></span></label>
        <label>服务器地址<input required value={fields.address} onChange={field('address')} placeholder="mc.example.com:25565" maxLength={300}/></label>
        <div className="mc-setup-row"><label>登录方式<select value={fields.auth} onChange={field('auth')}><option value="offline">离线身份</option><option value="microsoft">微软正版</option></select></label><label>{fields.auth==='microsoft'?'正版账号标识':'游戏角色名'}<input required value={fields.username} onChange={field('username')} maxLength={fields.auth==='microsoft'?254:16} autoComplete="off" placeholder="游戏账号，与角色显示名分开"/></label></div>
        <label className="mc-toggle"><input type="checkbox" checked={fields.managedGoals} disabled={!state.managedGoalsAvailable&&!fields.managedGoals} onChange={field('managedGoals')}/><span><strong>启用托管任务</strong><small>{state.managedGoalsAvailable?'沿用当前游戏账号和 DSH 默认模型。连接后，在 Minecraft 会话中说「把走到橡树旁交给托管任务，到了告诉我」。':'开启需安装包含托管核心的插件包。'}</small></span></label>
        <label>配置目标 <small>留空则先进入游戏；连接时，已结束、受阻或暂停的旧目标可由不同的新目标替换，进行中的目标保留。</small><textarea value={fields.goal} onChange={field('goal')} rows={2} maxLength={3000}/></label>
        <label className="mc-toggle"><input type="checkbox" checked={fields.newSession} onChange={field('newSession')}/><span><strong>新建会话</strong><small>不继承旧会话目标与对话，保留角色、皮肤、账号和服务器笔记。正常保存与重连沿用会话；要重做已完成的同一目标，可勾选此项。</small></span></label>
        {state.fields?.hasSession&&<button type="button" disabled={busy||opening} onClick={()=>action('save',{newSession:true})}>重置会话并保存配置</button>}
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
        <details><summary>协议与服务器登录密码</summary><label>Java 协议版本 <small>默认自动识别服务器</small><input value={fields.version} onChange={field('version')} placeholder="auto，例如 1.21.11" maxLength={32}/></label>
          <label>服务器 /login 密码 <small>普通服务器留空</small><input type="password" value={password} onChange={e=>setPassword(e.target.value)} maxLength={128} autoComplete="current-password" placeholder={state.fields?.hasLoginPassword?'已保存，留空沿用':'仅明确要求 /login 时填写'}/></label><small>未配置时不发送登录或注册命令。密码仅保存到当前 profile 的私有文件。</small>
          <p className="mc-setup-footnote"><a href="https://github.com/jcs130/dsh-minecraft-agent/blob/main/docs/qiandengji-invitation.md" target="_blank" rel="noopener noreferrer">可选：千灯纪邀请接入</a></p></details>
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
        <CharacterCardPanel state={state} fields={fields} onSelect={selectCard} onAction={onAction} disabled={busy||opening}/>
        {switchingCard&&<p role="status">更换角色卡需要在「连接」中勾选新建会话；原会话、旧角色卡和服务器笔记都会保留。</p>}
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
        {state.fields?.hasSession&&fields.dshPreset!==state.fields.dshPreset&&<p role="status">更换能力预设需要在「连接」中勾选新建会话；旧会话和游戏笔记保留，旧任务不会自动重放。</p>}
        {state.dshPresets?.find((p:any)=>p.id===fields.dshPreset)?.description&&<p>{state.dshPresets.find((p:any)=>p.id===fields.dshPreset).description}</p>}
        <h2 style={{fontSize:16,marginTop:24}}>MineDojo 外部知识库</h2>
        <label>本地索引路径<input value={fields.minedojoIndexFile} onChange={field('minedojoIndexFile')} maxLength={2000} placeholder="例如 D:/datasets/minedojo/wiki.sqlite"/><small>可留空。先按说明单独准备历史 Wiki 索引，不把资料写入个人记忆，也不在安装或游戏时自动下载。</small></label>
        <label>本地检索方式<select value={fields.minedojoRetrieval} onChange={field('minedojoRetrieval')}><option value="hybrid">关键词 + CPU 词元向量（默认）</option><option value="lexical">全文关键词</option><option value="local-vector">CPU 词元向量</option></select><small>CPU 词元向量是词面相似度，不是神经语义模型。需要神经 embeddings 时按核心说明显式配置。</small></label>
        <button type="button" disabled={busy||!state.fields?.minedojoIndexFile} onClick={checkReferences}>检查已保存的索引</button>
        <small>先仅保存配置，再检查；不必连接游戏或配置模型。<a href="https://github.com/jcs130/minecraft-ai-friend/blob/main/packages/agent-mc-world/docs/minedojo-knowledge.md" target="_blank" rel="noopener noreferrer">索引准备与 Agent 使用说明</a></small>
        {referenceInfo&&<p role="status">{referenceInfo.status==='ready'?`索引可读：${referenceInfo.index.pages} 页，${referenceInfo.index.chunks} 个片段。历史资料版本仍需核对。`:'索引未配置或状态未确认。原版知识仍可用。'}</p>}
        <label style={{marginTop:20}}>内置服务器笔记检索<select value={fields.notebookMode} onChange={field('notebookMode')}><option value="local-vector">离线 CPU 词元向量 + 关键词</option><option value="local">仅关键词</option><option value="vector">自定义 embeddings 语义向量</option></select><small>本地笔记始终保留。内置 CPU 向量不下载模型，计算词元相似度，不冒充神经语义模型。</small></label>
        {fields.notebookMode==='vector'&&<><label>Embeddings 完整地址<input value={fields.embeddingEndpoint} onChange={field('embeddingEndpoint')} maxLength={1000} placeholder="http://127.0.0.1:端口/v1/embeddings"/></label><label>向量模型<input value={fields.embeddingModel} onChange={field('embeddingModel')} maxLength={200}/></label><label>密钥环境变量名<input value={fields.embeddingKeyEnv} onChange={field('embeddingKeyEnv')} maxLength={120} placeholder="可留空；不填写密钥本身"/></label><small>仅在显式记录、同步和查询笔记时调用该服务；故障回退关键词并报告。HTTPS 或本机回环的 /embeddings 地址同时用于技能、帮助与经验的统一检索重排。</small></>}
        <h2 style={{fontSize:16,marginTop:24}}>版本与自动更新</h2>
        <p>当前插件版本：<strong>v{currentUpdate?.currentVersion??state.adapterVersion??'未知'}</strong>{currentUpdate?.checkedAt?` · 上次检查：${currentUpdate.checkedAt}`:''}</p>
        <label className="mc-toggle"><input type="checkbox" checked={fields.autoCheckUpdates} onChange={field('autoCheckUpdates')}/><span><strong>启动时自动检查 GitHub 更新</strong><small>默认开启；后台轻量检查新版本，不自动重连游戏。</small></span></label>
        <label className="mc-toggle"><input type="checkbox" checked={fields.autoInstallUpdates} onChange={field('autoInstallUpdates')}/><span><strong>空闲时自动安装更新</strong><small>默认关闭；仅在未连接游戏且 DSH 支持插件管理器热更新时自动下载、校验 SHA-256 并安装。</small></span></label>
        <label>更新通道<select value={fields.updateChannel} onChange={field('updateChannel')}><option value="prerelease">包含预览版（rc / stable，推荐）</option><option value="stable">仅正式稳定版</option></select></label>
        {currentUpdate?.updateAvailable&&<div className="mc-setup-opening" role="status"><strong>发现新版本：v{currentUpdate.latest?.version}</strong>{currentUpdate.latest?.notes&&<small style={{marginTop:6,whiteSpace:'pre-wrap'}}>{currentUpdate.latest.notes.slice(0,500)}</small>}</div>}
        {currentUpdate?.error&&<p className="mc-setup-error" role="alert">{currentUpdate.error}</p>}
        {currentUpdate?.manualCommand&&currentUpdate?.phase==='manual-required'&&<small>本地包已下载并校验：<code>{currentUpdate.downloadedPath}</code><br/>可执行升级命令：<code>{currentUpdate.manualCommand}</code></small>}
      </>}
    </fieldset>
    {tab==='plugins'&&<div className="mc-setup-actions" style={{marginTop:12}}><button type="button" disabled={busy} onClick={()=>runUpdate('check')}>检查更新</button>{currentUpdate?.updateAvailable&&<button className="mc-setup-connect" type="button" disabled={busy} onClick={()=>runUpdate('install')}>立即更新至 v{currentUpdate.latest?.version}</button>}</div>}
    {!opening&&<div className="mc-setup-actions"><button type="button" disabled={busy} onClick={()=>action('save')}>仅保存配置</button><button className="mc-setup-connect" type="submit" disabled={busy||!hasMainModel}>{busy?'处理中…':'保存并连接游戏'}</button></div>}</form>}
    {fullError&&<p className="mc-setup-error" role="alert">{fullError}</p>}{sessionBusyError&&!opening&&<button type="button" disabled={busy} onClick={()=>action('configure',{newSession:true})}>以新会话重新连接</button>}{notice&&<p role="status">{notice}</p>}<p className="mc-setup-footnote">凭据留在本机。普通聊天默认公屏；实际入服以认证和世界就绪为准。</p>
  </div>;
}
const CSS=`.mc-first-run{max-width:780px;margin:auto;padding:26px 28px;color:#dcebe5;font:13px/1.6 system-ui,"Microsoft YaHei",sans-serif}.mc-first-run *{box-sizing:border-box}.mc-first-run h1{margin:5px 0 8px;font-size:23px}.mc-first-run p{color:#aab9b0;margin:8px 0 16px}.mc-first-run label{display:flex;flex:1;min-width:0;flex-direction:column;gap:5px;margin-bottom:14px;font-size:12px}.mc-first-run input,.mc-first-run select,.mc-first-run textarea{width:100%;min-width:0;border:1px solid #40564a;border-radius:7px;padding:8px 10px;background:#18231d;color:#e6f0e9;font:inherit}.mc-first-run :focus-visible{outline:2px solid #91c6a7;outline-offset:2px}.mc-first-run small{display:block;font-size:11px;color:#96aa9e;font-weight:normal}.mc-first-run button{border:1px solid #40564a;border-radius:7px;padding:7px 11px;background:#1d2b23;color:#dcebe5;font:inherit;cursor:pointer}.mc-first-run button:disabled{opacity:.5;cursor:default}.mc-first-run button[aria-pressed=true]{background:#315b46;border-color:#91c6a7}.mc-first-run fieldset{margin:0;padding:0;border:0;min-width:0}.mc-setup-heading,.mc-setup-row,.mc-setup-actions,.mc-skin-row{display:flex;gap:14px;align-items:flex-start}.mc-setup-heading{justify-content:space-between;align-items:center}.mc-setup-eyebrow{font-size:10px;letter-spacing:2px;color:#91c6a7}.mc-setup-model{border-left:3px solid #91c6a7;background:#18231d;border-radius:6px;padding:10px 13px;margin:16px 0;display:flex;flex-direction:column;overflow-wrap:anywhere}.mc-setup-model>span{font-size:10px;color:#91c6a7}.mc-setup-tabs{display:flex;gap:5px;flex-wrap:wrap;padding:0 0 16px;margin-bottom:8px;border-bottom:1px solid #35463b}.mc-setup-tabs button{font-size:12px;flex:1;white-space:nowrap}.mc-first-run .mc-toggle{flex-direction:row;align-items:flex-start;gap:10px;border:1px solid #35463b;padding:12px;border-radius:8px}.mc-first-run .mc-toggle input{width:16px;height:16px;flex:none;margin-top:3px}.mc-preset-grid{display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin-bottom:16px}.mc-skin-preview{width:112px;height:112px;object-fit:contain;image-rendering:pixelated;border:1px solid #40564a;background:#27342b}.mc-skin-row>div{flex:1;min-width:0}.mc-first-run details{border-top:1px solid #35463b;padding:10px 0 15px}.mc-first-run summary{cursor:pointer;margin-bottom:12px;font-size:12px}.mc-setup-actions{margin-top:20px;align-items:stretch}.mc-setup-actions button{flex:1}.mc-first-run .mc-setup-connect{background:#9bd0af;color:#14261b;font-weight:600}.mc-first-run .mc-setup-footnote{font-size:10px;margin:12px 0;color:#91a89a}.mc-setup-footnote a{color:#a7dbbd}.mc-first-run .mc-setup-error{color:#f1b6ac}.mc-setup-opening{padding:12px;border:1px solid #40564a;border-radius:8px;margin-bottom:16px}.mc-setup-opening button{display:block;margin-top:8px}@media(max-width:520px){.mc-first-run{padding:20px 14px}.mc-setup-row,.mc-setup-heading{flex-direction:column;gap:0}.mc-setup-tabs button{flex:1 0 30%}.mc-first-run h1{font-size:21px}.mc-skin-preview{width:80px;height:80px}.mc-setup-actions{flex-direction:column;gap:8px}}`;
