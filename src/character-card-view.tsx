import {useState} from 'react';

const KINDS:[string,string][]= [['relationship','人物与关系'],['preference','偏好与习惯'],['plan','长期计划与约定'],['event','重要经历'],['lore','设定资料']];
const label=(kind:string)=>KINDS.find(([k])=>k===kind)?.[1]??kind;

/** Owner-side character card library: choose, create, duplicate, import/export, and curate long-term memory. */
export function CharacterCardPanel({state,fields,onSelect,onAction,disabled}:{state:any;fields:any;onSelect:(card:any|null)=>void;
  onAction:(action:string,config?:any)=>Promise<any>;disabled:boolean}) {
  const cards:any[]=state.characters??[];
  const selected=fields.characterId?cards.find(c=>c.id===fields.characterId):undefined;
  const [busy,setBusy]=useState(false),[message,setMessage]=useState(''),[memory,setMemory]=useState<any[]|null>(null);
  const [kind,setKind]=useState('relationship'),[text,setText]=useState('');
  const run=async(op:string,args:any={})=>{if(busy)return;setBusy(true);setMessage('');
    try{return await onAction('card',{op,...args});}catch(e:any){setMessage(e.message||'角色卡操作未确认。');}finally{setBusy(false);}};
  const download=(name:string,value:any)=>{const blob=new Blob([JSON.stringify(value,null,2)],{type:'application/json'});
    const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);};
  const importFile=async(e:any)=>{const file=e.target.files?.[0];e.target.value='';if(!file)return;
    if(file.size>4*1024*1024){setMessage('角色卡文件最大 4 MiB。');return;}
    const payload=file.type==='image/png'||file.name.toLowerCase().endsWith('.png')
      ?{pngBase64:await new Promise<string>((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(String(r.result).split(',')[1]);r.onerror=reject;r.readAsDataURL(file);})}
      :{json:await file.text()};
    const value=await run('import',payload);
    if(value?.card){const card=value.state?.characters?.find((c:any)=>c.id===value.card.id);if(card)onSelect(card);setMessage(`已导入「${value.card.name}」。保存配置后生效。`);}};
  const loadMemory=async()=>{if(!selected)return;const value=await run('memory',{id:selected.id});if(value)setMemory(value.entries);};
  return <section className="mc-card-panel">
    <label>角色卡<select value={fields.characterId||''} disabled={disabled||busy} onChange={e=>{const id=e.target.value;
      setMemory(null);onSelect(id==='new'?null:cards.find(c=>c.id===id)??null);}}>
      {!fields.characterId&&<option value="">（保存时为当前角色创建角色卡）</option>}
      {cards.map(c=><option key={c.id} value={c.id}>{c.name||'未命名角色'}{c.memoryCount?` · ${c.memoryCount} 条长期记忆`:''}</option>)}
      <option value="new">＋ 新建空白角色卡</option>
    </select><small>角色卡保存人设、皮肤和长期记忆，与服务器账号分开存放；升级插件、重置会话或更换服务器时选择同一张卡即可延续。</small></label>
    <div className="mc-card-actions">
      <button type="button" disabled={disabled||busy||!selected} onClick={async()=>{const v=await run('duplicate',{id:selected.id});
        const card=v?.state?.characters?.find((c:any)=>c.id===v.card?.id);if(card){onSelect(card);setMessage(`已复制为「${card.name}」。`);}}}>复制</button>
      <button type="button" disabled={busy||!selected} onClick={async()=>{const v=await run('export',{id:selected.id});
        if(v?.export)download(`${selected.name||'character'}.dsh-card.json`,v.export);}}>导出</button>
      <label className="mc-card-import">导入<input type="file" accept=".json,.png,application/json,image/png" disabled={disabled||busy} onChange={importFile}/></label>
      <button type="button" disabled={disabled||busy||!selected||selected.id===state.fields?.characterId}
        onClick={async()=>{if(!confirm(`删除角色卡「${selected.name}」及其长期记忆？`))return;const v=await run('delete',{id:selected.id});
          if(v)onSelect(cards.find(c=>c.id===state.fields?.characterId)??null);}}>删除</button>
    </div>
    <small>导入支持本插件导出的 JSON，以及 SillyTavern V1/V2/V3 角色卡（JSON 或 PNG）；角色书条目会作为设定资料写入长期记忆。</small>
    {selected&&<details onToggle={(e:any)=>{if(e.target.open&&memory===null)void loadMemory();}}>
      <summary>长期记忆（{selected.memoryCount??0} 条）</summary>
      <p className="mc-setup-footnote">Agent 会用 character_memory 记录关系、偏好、约定和经历；每次启动时注入人设。坐标与据点仍在服务器笔记中。</p>
      {memory?.length?<ul className="mc-card-memory">{memory.map(m=><li key={m.id}><span>{label(m.kind)}</span>{m.text}
        <button type="button" disabled={busy} onClick={async()=>{const v=await run('forget',{id:selected.id,entryId:m.id});if(v)setMemory(v.entries);}}>删除</button></li>)}</ul>
        :<p role="status">{memory?'暂无长期记忆。':'读取中…'}</p>}
      <div className="mc-setup-row"><label>类型<select value={kind} onChange={e=>setKind(e.target.value)}>{KINDS.map(([k,l])=><option key={k} value={k}>{l}</option>)}</select></label>
        <label>手动添加<input value={text} maxLength={600} onChange={e=>setText(e.target.value)} placeholder="例如：主人喜欢一起建造海边小屋"/></label></div>
      <button type="button" disabled={busy||!text.trim()} onClick={async()=>{const v=await run('remember',{id:selected.id,kind,text});if(v){setMemory(v.entries);setText('');}}}>添加记忆</button>
    </details>}
    {message&&<p role="status">{message}</p>}
  </section>;
}
export const CARD_CSS=`.mc-card-panel{border:1px solid #35463b;border-radius:8px;padding:12px;margin-bottom:16px}.mc-card-actions{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:8px}.mc-card-actions>*{flex:1}.mc-first-run .mc-card-import{flex-direction:row;justify-content:center;align-items:center;border:1px solid #40564a;border-radius:7px;padding:7px 11px;background:#1d2b23;margin:0;cursor:pointer;font-size:13px}.mc-card-import input{display:none}.mc-card-memory{list-style:none;padding:0;margin:0 0 12px;max-height:240px;overflow:auto}.mc-card-memory li{display:flex;gap:8px;align-items:flex-start;padding:6px 0;border-bottom:1px solid #26342b}.mc-card-memory li span{flex:none;font-size:10px;color:#91c6a7;border:1px solid #35463b;border-radius:4px;padding:0 5px}.mc-card-memory li button{margin-left:auto;flex:none;padding:2px 8px;font-size:11px}`;
