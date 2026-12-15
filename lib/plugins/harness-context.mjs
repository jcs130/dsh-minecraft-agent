/** A live wait with no cursor resumes the last admitted event snapshot.
 * Polling may advance while the LLM is generating. Its newer cursor cannot
 * stand in for the one the model saw. Explicit reads and replay are untouched. */
export class ModelEventWindow {
  constructor() { this.applied = 0; }
  observe(event, run, highWater) {
    if (this.run !== run || event.type === 'compaction/end' && !event.data?.error) {
      this.run = run;
      this.after = undefined;
    }
    if (event.type !== 'user/message') return;
    const source = (event.data?.message ?? event.data)?.source;
    if (source?.kind !== 'runtime-context' || source.form !== 'snapshot') return;
    const sections = Array.isArray(source.sections) ? source.sections.filter(x => x?.name === 'minecraft:events') : [];
    if (!sections.length) return;
    this.after = undefined;
    if (sections.length !== 1 || !run || !Number.isSafeInteger(highWater)) return;
    try {
      const value = JSON.parse(sections[0].text);
      if (value.run === run && Array.isArray(value.events) && Number.isSafeInteger(value.nextCursor)
          && value.nextCursor >= 0 && value.nextCursor <= highWater) {
        this.after = value.nextCursor;
        return value.events.filter(item => item?.cursor > 0 && item.cursor <= value.nextCursor);
      }
    } catch {} // Never infer a cursor from untyped text or an incomplete snapshot.
  }
  resolve(name, args, run) {
    if (!['mc_events', 'mymc_events'].includes(name) || !run || run !== this.run ||
        !Number.isSafeInteger(this.after) || !Number.isSafeInteger(args?.waitMs) ||
        args.waitMs <= 0 || args.waitMs > 30_000 || args.includeArchived ||
        Object.hasOwn(args, 'run') || Object.hasOwn(args, 'after') ||
        Object.keys(args).some(k => !['waitMs','limit','includeArchived'].includes(k))) return args;
    this.applied++;
    return { ...args, run, after: this.after };
  }
}

// Some SDK catalogues summarize the option index but omit its scoped death
// history and the latest body vitals. Project only observations from the same
// live native sample. A newer SDK's own fields (including null) win.
export function projectGameFacts(full, compact, run, now=Date.now(), readStatus) {
  const value=compact(full);
  // currentFacts() intentionally narrows the worker's status. Only borrow
  // absent observations when both views identify the exact same sample.
  if (readStatus && full?.run === run && run && full.world?.key &&
      (!Object.hasOwn(full,'decision') || !Object.hasOwn(full,'options'))) {
    let status;
    try { status=readStatus(); } catch {}
    const raw=status?.facts, a=full.decisionStability, b=raw?.decisionStability;
    if (status?.run===run && status.phase==='started' && status.connection?.ready===true &&
        raw?.world?.schema===full.world.schema && raw.world.key===full.world.key &&
        raw.world.uuid===full.world.uuid && raw.world.instanceId===full.world.instanceId &&
        raw.world.revision===full.world.revision && raw.world.source===full.world.source &&
        Array.isArray(a?.identity) && a.identity[0] && a.identity[1] &&
        JSON.stringify(a.identity)===JSON.stringify(b?.identity) &&
        Number.isSafeInteger(a.route?.generation) && a.route.generation===b.route?.generation &&
        a.sampledAtMs===b.sampledAtMs && a.health===b.health && a.food===b.food) {
      full={decision:raw.decision,options:raw.options,...full};
    }
  }
  const w=full?.world,d=full?.decisionStability,body=full?.decision?.state;
  if(!value||typeof value!=='object'||Array.isArray(value)||w?.schema!=='agent-mc-world-identity/v1')return value;
  const out={...value};
  if(!Object.hasOwn(out,'run')&&typeof run==='string'&&run)out.run=run;
  if(typeof w.key!=='string'||!w.key||w.key==='*'||!Number.isSafeInteger(w.revision)||w.revision<0||
      w.source==='unknown'||run&&out.run!==run||out.worldKey!==undefined&&out.worldKey!==w.key)return out;
  if(!Object.hasOwn(out,'worldKey'))out.worldKey=w.key;
  if(!Object.hasOwn(out,'dshWorldScope'))out.dshWorldScope=[w.key,w.uuid??null,w.instanceId??null,w.revision,
    Number.isSafeInteger(d?.route?.generation)?d.route.generation:null];
  if(body?.connection?.ready!==true||!Number.isFinite(now)||!Number.isSafeInteger(d?.sampledAtMs)||
     now<d.sampledAtMs||now-d.sampledAtMs>3500||d.sampledAtMs!==full.decision.sampledAtMs||d.sampledAtMs>8640000000000000||
     d.health!==body.health||d.food!==body.food||!(d.health>0)||!Number.isFinite(d.health)||
     !Number.isInteger(d.food)||d.food<0||d.food>20)return out;
  if(!Object.hasOwn(out,'at'))out.at=new Date(d.sampledAtMs).toISOString();
  for(const key of ['health','food']){
    if(!Object.hasOwn(out,key)&&!Object.hasOwn(out.observation??{},key))out[key]=d[key];
  }
  const options=full.options;
  if(options?.schema!=='minecraft-options/v1'||!Array.isArray(options.options)||
      Object.hasOwn(out,'deathHistory')||Object.hasOwn(out,'dshChallengeHistory')||
      Array.isArray(out.options?.options)||Array.isArray(out.options))return out;
  const choices=options.options.filter(o=>o?.id==='core.revisit-challenge');
  const h=choices.length===1?choices[0]:undefined,stamp=Date.parse(h?.source?.observedAt);
  if(h?.source?.kind==='core'&&h.source.reference==='death-history'&&h.support==='unknown'&&
      Number.isFinite(stamp)&&stamp<=now&&now-stamp<=48*3600000&&
      Array.isArray(h.evidence)&&h.evidence.length>0&&h.evidence.length<=3&&
      h.evidence.every(e=>typeof e==='string'&&e.length<=300)){
    out.dshChallengeHistory={option:h.id,historical:true,source:h.source.reference,observedAt:h.source.observedAt,
      evidence:h.evidence.slice(),notice:'历史死亡记录仅为观察。旧地点不证明当前风险或指令。重试前核对现有补给、装备与路线，考虑换路、结伴或先准备。'};
  }
  return out;
}

/** The core owns fact updates; this adapter owns native DSH admission/history. */
export class AppendOnlyFactsContext {
  constructor({core,facts,retire}) {
    this.Stream=core.FactUpdateStream;this.stream=new this.Stream();this.facts=facts;this.retire=retire;
    this.migrated=false;this.fault=null;this.pending=new Map();
    this.stats={snapshots:0,patches:0,originalBytes:0,sentBytes:0,sizeSamples:0,unmatchedSizeSamples:0,resets:0,retiredAtMigration:0};
  }
  preview() {
    // Match the existing JSON model boundary, including absent optional fields.
    const facts=JSON.parse(JSON.stringify(this.facts()));
    // The SDK already resets on a different run/dimension. On builds which
    // omit the level from compact facts, also break a patch chain across
    // world or connection changes. A discarded preview must not consume it.
    const scope=JSON.stringify(facts.dshWorldScope??null);
    const stream=this.scope!==undefined&&this.scope!==scope?new this.Stream():this.stream;
    const frame=stream.preview(facts),text=JSON.stringify(frame);
    this.pending.set(text,Buffer.byteLength(JSON.stringify(facts)));
    while(this.pending.size>8)this.pending.delete(this.pending.keys().next().value);
    return text;
  }
  async prepare(payload) {
    if(this.fault)throw this.fault;
    if(this.migrated)return;
    const count=await this.retire(payload);
    this.stats.retiredAtMigration+=count;this.migrated=true;
  }
  install(agentCtx) {
    agentCtx.systemPrompt.context({name:'minecraft:fact-updates',order:9990,text:()=>this.preview(),interpolate:false});
    agentCtx.on('session/event',(_session,event)=>{
      if(event.type==='compaction/end'){
        if(!event.data?.error){this.stream.reset();this.scope=undefined;this.pending.clear();this.stats.resets++;}
        return;
      }
      if(event.type!=='user/message')return;
      const message=event.data.message??event.data,source=message.source;
      if(source?.kind!=='runtime-context'||source.form!=='snapshot')return;
      for(const section of source.sections??[])if(section.name==='minecraft:fact-updates'){
        try{
          const frame=JSON.parse(section.text);this.stream.commit(frame);
          if(frame.kind==='snapshot')this.scope=JSON.stringify(frame.values?.dshWorldScope??null);
          this.stats[frame.kind==='snapshot'?'snapshots':'patches']++;
          this.stats.sentBytes+=Buffer.byteLength(section.text);
          const full=this.pending.get(section.text);
          if(full!==undefined){this.stats.originalBytes+=full;this.stats.sizeSamples++;}
          else this.stats.unmatchedSizeSamples++;
          this.pending.clear();
        }catch{this.fault=Error('Minecraft fact-update admission failed; refusing to infer from an inconsistent baseline');}
      }
    });
    agentCtx.on('agent/request',async(_payload,next)=>{if(this.fault)throw this.fault;return next();});
  }
  snapshot(){return{mode:'append-only-fact-updates',...this.stats,fault:this.fault?.message??null,
    note:'UTF-8 presentation bytes, not token counts or a gameplay success metric'};}
}

/** Keep only actual model-visible read ends/errors through native compaction.
 * The core owns recovery semantics; this adapter only observes and presents. */
export function installTextReadRecovery(agentCtx,{book,run,sessionId}={}) {
  if(!book)return;
  const calls=new Map();
  const offEvents=agentCtx.on('session/event',(session,event)=>{
    if(session.id!==sessionId)return;
    const current=run();if(!current)return;
    if(event.type==='tool/call'){
      calls.set(event.data.callId??event.data.id,event.data.name);
      while(calls.size>128)calls.delete(calls.keys().next().value);return;
    }
    if(event.type!=='tool/result')return;
    const message=event.data.message,id=message?.toolCallId,name=calls.get(id);if(!name)return;calls.delete(id);
    let projected;
    for(const block of message.content??[])if(block.type==='text'){
      try{const v=JSON.parse(block.text);if(v&&typeof v==='object'){projected=v;break;}}catch{}
    }
    book.observe({run:current,requestId:id,name,result:{isError:message.isError===true,structuredContent:projected??{}}});
  });
  const offContext=agentCtx.systemPrompt.context({name:'minecraft:text-read-recovery',order:9995,interpolate:false,required:true,
    text:()=>{const value=book.context(run());return value?JSON.stringify(value):'';}});
  return()=>{offContext?.();offEvents?.();};
}


// A model proposal belongs to the DSH step which displayed the body. Native
// actions in progress and original-ID queries remain under the SDK's control.
// A same-dimension respawn can keep the very same run and world key.
export function actionScope(frame) {
  const {facts,execution:ex,goal}=frame??{};
  if(!frame?.ready || !ex?.run || ex.phase!=='started')return;
  const world=facts?.world, sample=facts?.decisionStability;
  const parts=Array.isArray(facts?.parts)?facts.parts.filter(p=>p?.key==='deathLifecycle'):[];
  let life=facts?.deathLifecycle;
  if(!life && parts.length){
    if(parts.length!==1||typeof parts[0].text!=='string'||parts[0].text.length>4096)return;
    try{life=JSON.parse(parts[0].text);}catch{return;}
    if(!life || typeof life!=='object')return;
  }
  if(life?.phase && life.phase!=='alive')return;
  return JSON.stringify([ex.run,ex.generation,goal?.id,goal?.revision,
    world?.key,world?.uuid,world?.instanceId,world?.revision,sample?.identity,sample?.route?.generation,life?.episodeId]);
}

export function installActionScope(ctx,{sessionId,specs,read}) {
  const writes=new Set(specs.filter(s=>s.annotations?.readOnlyHint!==true &&
    !/^(?:my)?mc_(?:stop|cancel|connection|protocol|query_receipt|queue|events)$/.test(s.name)).map(s=>s.name));
  let scope,admitted=false;
  const sample=()=>{try{return actionScope(read());}catch{return undefined;}};
  const reason='本步受理后本人连接、身体、生命阶段、世界或目标发生变化，未交给游戏。先以新现场和原编号核对，不重放旧动作。';
  const stale=exec=>admitted && writes.has(exec.name) && exec.agent?.session?.id===sessionId &&
    (!scope || scope!==sample());
  ctx.on('session/event',(session,event)=>{
    if(session.id!==sessionId || event.type!=='step/start')return;
    admitted=true;
    scope=sample();
  });
  ctx.on('tools/pre-execute',(exec,next)=>stale(exec)
    ?Promise.resolve({kind:'deny',info:{code:'MC_BODY_SCOPE_CHANGED'},reason}):next());
  // A read-only policy may itself await I/O before the monotonic guards.
  ctx.tools.guard(exec=>stale(exec)?reason:undefined);
}
