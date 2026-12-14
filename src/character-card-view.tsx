import {useEffect, useRef, useState} from 'react';

const KINDS = [
  ['relationship','人物与关系'], ['preference','偏好与习惯'], ['plan','长期计划与约定'],
  ['event','重要经历'], ['lore','设定资料'],
];
const label = (kind:string) => KINDS.find(([key]) => key === kind)?.[1] ?? kind;
const errorText = (error:unknown) => error instanceof Error && error.message
  ? error.message : '操作结果未确认，请先核对角色卡。';
type CardAction = (action:string, config?:any) => Promise<any>;
type Props = {
  state:any; fields:any; onSelect:(card:any|null) => void; onAction:CardAction;
  disabled:boolean; pendingCard?:boolean;
};

async function importPayload(file:File) {
  if (file.size > 4 * 1024 * 1024) throw Error('请选择不超过 4 MiB 的角色卡文件。');
  if (file.type === 'image/png' || /\.png$/i.test(file.name)) {
    const pngBase64 = await new Promise<string>((resolve,reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(',')[1]);
      reader.onerror = reader.onabort = () => reject(Error('无法读取 PNG 角色卡，请重新选择文件。'));
      reader.readAsDataURL(file);
    });
    return {pngBase64};
  }
  return {json:await file.text()};
}

function downloadCard(name:string, value:any) {
  const blob = new Blob([JSON.stringify(value,null,2)], {type:'application/json'});
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = (name || 'character').replace(/[\\/:*?"<>|]/g, '_') + '.dsh-card.json';
  try { link.click(); } finally { setTimeout(() => URL.revokeObjectURL(url), 1000); }
}

/** A separate keyed instance owns the entries, draft and outstanding reads of exactly one card. */
function CardMemory({card,onAction,busy,run}: {
  card:any; onAction:CardAction; busy:boolean;
  run:(operation:()=>Promise<void>)=>Promise<void>;
}) {
  const [entries,setEntries] = useState<any[]|null>(null);
  const [error,setError] = useState('');
  const [retry,setRetry] = useState(0);
  const [query,setQuery] = useState('');
  const [kind,setKind] = useState('relationship');
  const [text,setText] = useState('');
  const [notice,setNotice] = useState('');
  useEffect(() => {
    let active = true;
    setError('');
    setEntries(null);
    void (async () => {
      try {
        const response = await onAction('card',{op:'memory',id:card.id});
        if (!Array.isArray(response?.entries)) throw Error('未能读取这张卡的记忆。');
        if (active) setEntries(response.entries);
      } catch (err) { if (active) setError(errorText(err)); }
    })();
    return () => { active = false; };
  }, [card.id,retry]);

  if (!entries) return error
    ? <div role="alert" className="mc-card-error">{error} <button type="button" onClick={()=>setRetry(n=>n+1)}>重新读取</button></div>
    : <p role="status">正在读取记忆…</p>;

  const search = query.trim().toLowerCase();
  const results = entries.filter(entry => (label(entry.kind)+' '+entry.text).toLowerCase().includes(search));
  const edit = (entry?:any) => {
    if (busy || (!entry && !text.trim())) return;
    if (entry && !window.confirm('确定从「'+card.name+'」永久删除这条记忆吗？\n\n'+entry.text)) return;
    void run(async () => {
      setNotice('');
      setError('');
      try {
        const result = await onAction('card',entry
          ? {op:'forget',id:card.id,entryId:entry.id}
          : {op:'remember',id:card.id,kind,text:text.trim()});
        if (!Array.isArray(result?.entries)) throw Error('记忆变更未确认，请重新读取后核对。');
        setEntries(result.entries);
        if (!entry) { setText(''); setQuery(''); }
        setNotice(entry ? '已删除这条记忆。' : '已保存到这张角色卡。');
      } catch (err) { setError(errorText(err)); }
    });
  };
  return <div className="mc-memory-editor">
    <small>这里记录关系、偏好和约定。修改会直接保存到「{card.name}」，下次启动时载入。</small>
    <label>搜索记忆<input type="search" value={query} onChange={e=>setQuery(e.target.value)} placeholder="输入关键词或类型"/></label>
    {results.length ? <ul className="mc-card-memory">{results.map(entry=>
      <li key={entry.id}>
        <span>{label(entry.kind)}</span><div>{entry.text}</div>
        <button type="button" disabled={busy} onClick={()=>edit(entry)}>删除记忆</button>
      </li>)}</ul> : <p role="status">{entries.length ? '没有匹配的记忆。' : '还没有长期记忆，可以在下方添加。'}</p>}
    <label>记忆类型<select value={kind} disabled={busy} onChange={e=>setKind(e.target.value)}>
      {KINDS.map(([key,title])=><option key={key} value={key}>{title}</option>)}
    </select></label>
    <label>记忆内容<textarea rows={2} value={text} maxLength={600} disabled={busy} onChange={e=>setText(e.target.value)}
      placeholder="例如，和小伙伴约好周末一起建桥。"/></label>
    {entries.length >= 200 && <small>最多保留 200 条，添加新内容会替换最早的一条。</small>}
    <button type="button" disabled={busy||!text.trim()} onClick={()=>edit()}>添加记忆</button>
    {error && <p className="mc-card-error" role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
  </div>;
}

export function CharacterCardPanel({state,fields,onSelect,onAction,disabled,pendingCard=false}:Props) {
  const cards:any[] = state.characters ?? [];
  const selected = cards.find(card => card.id === fields.characterId);
  const bound = state.fields?.characterId;
  const playing = state.phase === 'enabled' || state.phase === 'opening';
  const [name,setName] = useState('');
  const [open,setOpen] = useState(false);
  const [busy,setBusy] = useState(false);
  const lock = useRef(false);
  const file = useRef<HTMLInputElement>(null);
  const [message,setMessage] = useState('');
  const [error,setError] = useState('');
  const locked = disabled || playing || busy;
  const run = async (operation:()=>Promise<void>) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true); setMessage(''); setError('');
    try { await operation(); }
    catch (err) { setError(errorText(err)); }
    finally { lock.current = false; setBusy(false); }
  };
  const select = (card:any|null, note='') => {
    setMessage(note); setError(''); onSelect(card);
  };
  const add = (op:'create'|'duplicate'|'import', source?:File) => {
    if (locked || (op==='create' && !name.trim())) return;
    void run(async () => {
      const args = source ? await importPayload(source) : op==='create' ? {name:name.trim()} : {id:selected.id};
      const result = await onAction('card',{op,...args});
      const target = result?.state?.characters?.find((card:any)=>card.id===result.card?.id);
      if (!target) throw Error('未能确认目标角色卡。请先核对卡片列表，避免重复创建。');
      if (op==='create') setName('');
      const verb = {create:'创建',duplicate:'复制',import:'导入'}[op];
      select(target, '已'+verb+'并选中「'+target.name+'」。保存配置后将使用这张卡。');
    });
  };
  const remove = () => {
    if (locked || !selected || selected.id===bound) return;
    if (!window.confirm('确定永久删除角色卡「'+selected.name+'」和卡内全部长期记忆吗？')) return;
    void run(async () => {
      const result = await onAction('card',{op:'delete',id:selected.id});
      const remaining = result?.state?.characters;
      if (!Array.isArray(remaining) || remaining.some(card=>card.id===selected.id)) throw Error('删除结果未确认，请先核对角色卡列表。');
      select(remaining.find(card=>card.id===bound) ?? null, '已删除角色卡「'+selected.name+'」。');
    });
  };
  return <section className="mc-card-panel" aria-label="角色卡" aria-busy={busy}>
    <strong>角色卡</strong>
    <small>换服务器、换账号或新建会话时，选择同一张卡即可沿用人设、皮肤和长期记忆。坐标和据点单独存放在服务器笔记中。</small>
    {playing ? <small>游玩中可以查看和整理记忆、导出角色卡。请先停止游戏再切换角色或修改人设。</small> :
      <div className="mc-card-create">
        <label>新卡名称<input value={name} maxLength={80} disabled={locked} placeholder="例如，小岚"
          onChange={e=>setName(e.target.value)} onKeyDown={e=>{
            if (e.key==='Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); add('create'); }
          }}/></label>
        <button type="button" disabled={locked||!name.trim()} onClick={()=>add('create')}>创建并选中</button>
        <small>只需起个名字即可创建空白卡，无需填写服务器或登录。</small>
      </div>}
    <label>选择角色卡<select value={selected?.id ?? ''} disabled={locked||!cards.length}
      onChange={e=>{const target=cards.find(card=>card.id===e.target.value);if (target) select(target);}}>
      {!selected && <option value="" disabled>{cards.length?'请选择一张角色卡':'还没有卡，请创建或导入'}</option>}
      {cards.map(card=><option key={card.id} value={card.id}>{card.name||'未命名角色'}{card.id===bound?' · 已绑定':''} · {card.memoryCount??0} 条记忆</option>)}
    </select></label>
    {pendingCard && <p role="status" className="mc-card-warning">人设有未保存的改动。复制和导出只包含已保存的版本。切换角色卡前，请先保存需要保留的改动。</p>}
    <div className="mc-card-actions">
      {!playing && <>
        <input ref={file} hidden type="file" accept=".json,.png,application/json,image/png" disabled={locked}
          onChange={e=>{const source=e.target.files?.[0];e.target.value='';if (source) add('import',source);}}/>
        <button type="button" disabled={locked} onClick={()=>file.current?.click()}>导入角色卡</button>
        <button type="button" disabled={locked||!selected} onClick={()=>add('duplicate')}>复制并选中</button>
      </>}
      <button type="button" disabled={busy||!selected} onClick={()=>void run(async()=>{
        const result = await onAction('card',{op:'export',id:selected.id});
        if (!result?.export) throw Error('导出未确认，请核对这张角色卡。');
        downloadCard(selected.name,result.export);
        setMessage('已请求下载，请在浏览器中确认。');
      })}>导出角色卡</button>
      {!playing && <button type="button" disabled={locked||!selected||selected.id===bound} onClick={remove}>删除角色卡</button>}
    </div>
    {selected && selected.id===bound && !playing && <small>这张卡已绑定账号，换绑后才能删除。</small>}
    <small>复制和导出包含人设、已保存的皮肤和长期记忆，不含登录凭据或服务器笔记。记忆可能含私人信息，分享前请检查文件。</small>
    {!playing && <small>可导入本插件导出的 JSON 或 SillyTavern 角色卡（JSON、PNG，最大 4 MiB）。导入会创建新卡。</small>}
    {error && <p className="mc-card-error" role="alert">{error}</p>}
    {message && <p role="status">{message}</p>}
    {selected && <details open={open} onToggle={event=>setOpen(event.currentTarget.open)}>
      <summary>长期记忆（{selected.memoryCount??0} 条）</summary>
      {open && <CardMemory key={selected.id} card={selected} onAction={onAction} busy={busy} run={run}/>}
    </details>}
  </section>;
}

export const CARD_CSS = `
.mc-card-panel{border:1px solid #3b5044;border-radius:10px;padding:14px;margin-bottom:18px;min-width:0;overflow-wrap:anywhere;container-type:inline-size}
.mc-first-run .mc-card-panel>strong{display:block;font-size:15px}
.mc-first-run .mc-card-panel small{display:block;line-height:1.6;margin:6px 0}
.mc-first-run .mc-card-panel label{display:flex;flex-direction:column;gap:5px;margin:12px 0 8px;min-width:0}
.mc-first-run .mc-card-panel :is(select,input,textarea){width:100%;min-width:0;max-width:100%;box-sizing:border-box}
.mc-first-run .mc-card-panel [hidden]{display:none}
.mc-card-create{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:end;gap:0 8px}
.mc-first-run .mc-card-create>label{margin-bottom:0}
.mc-first-run .mc-card-create>button{min-height:37px;background:#9bd0af;color:#14261b;font-weight:600}
.mc-card-create>small{grid-column:1/-1}
.mc-card-actions{display:grid;gap:8px;grid-template-columns:repeat(auto-fit,minmax(min(110px,100%),1fr));margin:10px 0}
.mc-first-run .mc-card-panel button{white-space:normal;line-height:1.5;min-width:0;min-height:34px}
.mc-first-run .mc-card-panel .mc-card-error{color:#ffb4ab}
.mc-first-run .mc-card-panel .mc-card-warning{color:#f2ce94}
.mc-first-run .mc-card-panel details{margin:12px 0 0;padding:12px 0 0;border-top:1px solid #35463b}
.mc-first-run .mc-card-panel summary{cursor:pointer;font-size:13px;margin:0}
.mc-card-memory{list-style:none;padding:0;margin:0;max-height:264px;overflow:auto}
.mc-card-memory li{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:3px 10px;align-items:center;padding:9px 0;border-bottom:1px solid #35463b}
.mc-card-memory li>span{color:#91c6a7;font-size:11px}
.mc-card-memory li>div{white-space:pre-wrap;overflow-wrap:anywhere;grid-column:1}
.mc-first-run .mc-card-memory li>button{grid-column:2;grid-row:1/3;padding:5px 8px;font-size:12px}
@container(max-width:300px){.mc-card-create{grid-template-columns:1fr;gap:6px}.mc-first-run .mc-card-panel button{min-height:38px}}
`;
