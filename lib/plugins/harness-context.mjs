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

/** The core owns fact updates; this adapter owns native DSH admission/history. */
export class AppendOnlyFactsContext {
  constructor({core,facts,retire}) {
    this.stream=new core.FactUpdateStream();this.facts=facts;this.retire=retire;
    this.migrated=false;this.fault=null;this.pending=new Map();
    this.stats={snapshots:0,patches:0,originalBytes:0,sentBytes:0,sizeSamples:0,unmatchedSizeSamples:0,resets:0,retiredAtMigration:0};
  }
  preview() {
    // Match the existing JSON model boundary, including absent optional fields.
    const facts=JSON.parse(JSON.stringify(this.facts()));
    const frame=this.stream.preview(facts),text=JSON.stringify(frame);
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
        if(!event.data?.error){this.stream.reset();this.pending.clear();this.stats.resets++;}
        return;
      }
      if(event.type!=='user/message')return;
      const message=event.data.message??event.data,source=message.source;
      if(source?.kind!=='runtime-context'||source.form!=='snapshot')return;
      for(const section of source.sections??[])if(section.name==='minecraft:fact-updates'){
        try{
          const frame=JSON.parse(section.text);this.stream.commit(frame);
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
