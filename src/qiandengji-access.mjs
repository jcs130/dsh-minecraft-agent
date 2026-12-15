import {readFile, lstat, open, rename, unlink} from 'node:fs/promises';
import {isAbsolute, resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import { actionScope } from './harness-context.mjs';

/** Never reinterpret a name from an unknown server pack. World #218's
 * party.status reads the authenticated roster, not the guild invitation. */
export function partySelectors(definitions) {
  if (!Array.isArray(definitions)) return;
  const existing = definitions.filter(d => d?.id?.startsWith('party.'));
  if (!existing.length) return {invitation:'party.invitation',roster:'party.roster'};
  if (existing.length !== 1 || existing[0].id !== 'party.status') return;
  try {
    if (typeof existing[0].matchReply !== 'function' ||
      existing[0].command([]) !== '/mycli social party status --json') return;
    return {invitation:'party.invitation',roster:'party.status'};
  } catch { return; }
}

/** The explicit server pack owns its existing selectors and safety policy. */
export function needsPartyAdapter(config, definitions, injected = false) {
  return config.serverPack === 'qiandengji' && config.autonomy?.mode === 'continuous' &&
    config.autonomy?.partyAssist !== false && typeof config.goal === 'string' && !!config.goal.trim() &&
    !injected && !config.managedGoals && config.minecraft?.provider !== 'java-client' &&
    Array.isArray(definitions) && definitions.some(d => d?.id === 'trial.status') &&
    !!partySelectors(definitions);
}

// The pack can return an empty items[] and a populated story tree. Keep
// the signed-in user's read-only opportunity distinct from accepted work.
// Never surface arbitrary titles, text, commands or chapter rewards.
const chapterFields = new Set(['id','title','kind','parentId','requires','state','sourceId',
  'enrolled','tracking','detailsCommand','nextCommand']);
export function chapterOpportunity(definition, value, {identity, generation, world, now} = {}) {
  const d = value?.data, q = d?.reply?.data, tree = q?.tree, nodes = tree?.nodes;
  const uuid = v => typeof v === 'string' ? v.replaceAll('-','').toLowerCase() : '';
  const self = uuid(identity?.[1]);
  if (!identity?.[0] || !/^[a-f0-9]{32}$/.test(self) || !Number.isSafeInteger(generation) ||
      !Number.isSafeInteger(now) || !Number.isSafeInteger(d?.sentAtMs) || d.sentAtMs > now ||
      now - d.sentAtMs >= 45000 || value.failed || d.query !== 'journal' ||
      !Array.isArray(d.arguments) || d.arguments.length !== 1 || d.arguments[0] !== 'story' ||
      d.phase !== 'replied' || d.outcomeUnknown !== false || d.partialReply || d.reused || d.busy ||
      !/^query-[a-zA-Z0-9_-]{1,100}$/.test(d.requestId) || d.reply?.ok !== true || d.reply.dataTruncated ||
      typeof d.generation !== 'string' || d.generation.split(':')[1] !== String(generation) ||
      q?.schemaVersion !== 1 || q.type !== 'journal' || q.scope !== 'self' || q.readOnly !== true ||
      !sameSubject(q,self,world) || !sameSubject(tree,self,world) ||
      q.filter !== 'story' || q.storageUncertain !== false || uuid(q.subjectUuid) !== self ||
      !Number.isSafeInteger(q.observedAt) || Math.abs(d.sentAtMs-q.observedAt) > 5000 ||
      !['sourcesPending','accepted','in_progress','blocked','paused','ready_to_turn_in','ready_to_claim',
        'reward_uncertain'].every(k => q.counts?.[k] === 0) ||
      q.page !== 1 || q.pages !== 1 || !Array.isArray(q.items) || q.items.length ||
      tree?.id !== 'mainline' || tree.sourceSystem !== 'story' || tree.state !== 'available' ||
      tree.enrolled !== false || !Array.isArray(nodes) || nodes.length < 1 || nodes.length > 64 ||
      nodes.length !== q.total || nodes.length !== tree.target) return;
  try { if (!d.command || d.command !== definition.command(d.arguments)) return; } catch { return; }
  const complete = new Set(), ids = new Set();
  let next;
  for (const node of nodes) {
    if (!sameSubject(node,self,world) || node?.kind !== 'chapter' || node.parentId !== tree.id || node.id !== node.sourceId ||
        typeof node.id !== 'string' || !/^[a-z][a-z0-9_]{1,63}$/.test(node.id) || ids.has(node.id) ||
        node.enrolled !== false || node.tracking !== false) return;
    ids.add(node.id);
    if (node.state === 'complete') complete.add(node.id);
    else if (node.state === 'available' && !next) next = node;
    else if (node.state !== 'locked') return;
  }
  if (!next || complete.size !== tree.progress || Object.keys(next).some(k => !chapterFields.has(k)) ||
      !Array.isArray(next.requires) || !next.requires.every(r => complete.has(r)) ||
      next.detailsCommand !== '/mycli world story info '+next.id ||
      next.nextCommand !== '/mycli world story start '+next.id ||
      tree.nextCommand !== next.nextCommand) return;
  return {chapter:next.id, sourceRequestId:d.requestId, observedAt:q.observedAt, sentAtMs:d.sentAtMs};
}

// A fresh SDK trial is active work even when the native queue is empty.
// No text parsing, implicit votes, action grants or completion decisions.
export function currentTrialView(facts, now=Date.now()) {
  const state=facts?.decision?.state, t=state?.currentTrial;
  if (!t || !facts.world?.key || facts.world.key==='*' || t.worldKey!==facts.world.key ||
      t.source!=='MC_TRIAL_STATE' || t.status!=='observed' || t.fresh!==true ||
      t.requiresStatusRead!==false || t.query!=='trial.status' || t.participant!==true || t.active!==true ||
      !Number.isSafeInteger(t.observedAtMs) || !Number.isSafeInteger(now) ||
      now<t.observedAtMs || now-t.observedAtMs>60000 || !Number.isSafeInteger(t.floor) || t.floor<1 ||
      !Number.isSafeInteger(t.revision) || t.revision<1 || typeof t.run!=='string' ||
      !/^[a-zA-Z0-9_-]{1,96}$/.test(t.run)) return;
  const rows=state.rpgProgress;
  if (rows!==undefined && !Array.isArray(rows)) return;
  const trials=rows?.filter(x=>x?.kind==='trial') ?? [];
  if (trials.length>1 || trials.some(x=>x.runId!==t.run || x.floor!==t.floor || x.verified ||
      x.observedAt!==t.observedAtMs || x.expiresAt && x.expiresAt<=now)) return;
  const rest=t.guidance?.source==='server' && t.guidance.automaticExecution===false &&
    t.guidance.reason==='wait_next_floor' && t.floorCleared===true && t.remainingMobs===0;
  const players=t.party?.presentPlayers;
  return {floor:t.floor, participant:true, intermission:rest,
    ...(Number.isSafeInteger(players)&&players>=1 ? {players} : {}),
    guidance:rest ? '本人正在试炼层间休整。按当前许可补给、复盘或交流，等待换层。不能据此认定整场已完成。'
      : '本人正在试炼，优先现场安全和同伴协作。待本人回执确认离场后再续接场外目标。'};
}

// A passive roster has no request to answer. Preserve the priority of an
// actual invitation, a pending result, a gathering or a current encounter.
export function partyNeedsAttention(p,now=Date.now()) {
  if (!p) return false;
  return !(p.partnerReady===true && ['trial','status'].includes(p.phase) && !p.gather &&
    !p.verifyNotice && !p.afterTravel && !p.permit && !p.replyPermit && !p.travel && !p.preparation &&
    Number.isSafeInteger(p.at) && now>=p.at && now-p.at<=3500 &&
    (p.noticeAt==null || Number.isSafeInteger(p.noticeAt)&&now-p.noticeAt>=60000));
}

// A single main story may coexist with independent contracts. Correlate each
// row against the installed pack's own projection. This is presentation only.
const uuidOf = x => typeof x === 'string' ? x.replaceAll('-','').toLowerCase() : '';
const sameSubject = (x, subject, world) => !!x &&
  (x.subjectUuid===undefined||uuidOf(x.subjectUuid)===subject) &&
  (x.worldKey===undefined||x.worldKey===world);
const progressCounts = (c,n) => Number.isSafeInteger(n) && n>=1 && n<=7 &&
  c?.accepted===n && c.in_progress===n && c.sourcesPending===0 &&
  ['blocked','paused','ready_to_turn_in','ready_to_claim','reward_uncertain'].every(k=>c[k]===undefined||c[k]===0);
function matchesContracts(rows, q, subject, world, now) {
  if(q.items.length===1)return true;
  if(q.page!==1||q.schemaVersion!==1||rows.length!==q.items.length)return false;
  const contracts=rows.filter(r=>r?.kind==='contract');
  if(contracts.length!==q.items.length-1)return false;
  const runs=new Set();
  for(const x of q.items){
    if(x?.sourceSystem==='story')continue;
    if(x?.sourceSystem!=='contract'||!sameSubject(x,subject,world)||x.readOnly!==true||
       typeof x.sourceId!=='string'||!/^[a-z0-9_]{1,80}$/.test(x.sourceId)||
       x.itemId!=='contract:'+x.sourceId||x.taskKey!==x.itemId+':'+x.runId||
       !/^[a-f0-9]{32}$/.test(uuidOf(x.runId))||runs.has(uuidOf(x.runId))||
       x.state!=='active'||x.phase!=='active'||x.journalState!=='in_progress'||x.reason!=='observed'||
       x.issuer||x.blockedBy||x.durableConfirmed===false)return false;
    const r=contracts.find(t=>t.id===x.sourceId&&t.runId===x.runId);
    if(!r||!sameSubject(r,subject,world)||r.verified||r.blockedBy||r.issuer||
       r.observedAt!==q.observedAt||r.phase!==x.phase||r.journalState!==x.journalState||r.next!==x.nextCommand||
       r.progress!==x.progress||r.target!==x.target||r.stage!==x.stage||r.expiresAt&&r.expiresAt<=now)return false;
    runs.add(uuidOf(x.runId));
  }
  return runs.size===contracts.length;
}
const guidanceByKind = {
  combat_role: ['profession.status', '/mycli profession list', '先确认本人是否已有职业，再按职业目录和队伍情况比较候选职业的起始技能。查看目录不算选职，选择后以本人保存结果为准。'],
  combat_ready: ['skills.status', '/mycli skills list', '核对本人当前可用的主动技和准备状态。区分可施法技能和学习节点，按服务器条件决定下一步。'],
  contract: ['journal', /^\/mycli tasks info [a-z0-9_]{1,64}$/, '按主线要求的具体委托核对本人任务页。其他并行支线的进度不能替代主线条件。'],
  trial_floor: ['trial.status', '/mycli goto arena', '核对本人所在试炼、参赛资格和目标层。到场、入场、通关分别确认。'],
};
// A guild status route names no contract. Read the required ID from the
// current story stage and keep the live contract on a separate evidence path.
export function guildRequirement(stage,next) {
  const id=stage?.contractId;
  if(stage?.kind==='contract'&&stage.current===true&&stage.done===false&&
     next==='/mycli guild status'&&stage.nextCommand===next&&
     typeof id==='string'&&/^[a-z0-9_]{1,64}$/.test(id))return id;
}
function stageAdvice(definitions,x,r,rows) {
  if(!Array.isArray(x.stages)||x.stages.length>64||x.readOnly!==true||x.state!=='active'||
    x.phase!=='active'||x.journalState!=='in_progress'||x.reason!=='observed'||x.durableConfirmed===false||
    x.blockedBy||x.issuer||x.itemId!=='story:'+x.sourceId||x.taskKey!==x.itemId)return;
  const current=x.stages.filter(t=>t?.current===true),c=current[0];
  if(current.length!==1||c.id!==x.stage||c.done!==false||c.nextCommand!==x.nextCommand||
     r.next!==x.nextCommand||typeof c.kind!=='string'||!Object.hasOwn(guidanceByKind,c.kind))return;
  const [query,next,guidance]=guidanceByKind[c.kind];
  const requiredContract=guildRequirement(c,r.next);
  if(!requiredContract&&(typeof r.next!=='string'||(typeof next==='string'?r.next!==next:!next.test(r.next))))return;
  const def=definitions.find(t=>t?.id===query);
  try { if(typeof def?.matchReply!=='function'||!def.command(query==='journal'?['mine']:[]))return; }
  catch { return; }
  if(requiredContract) {
    const tasks=rows.filter(t=>t?.kind==='contract'),active=tasks[0];
    if(rows.length!==2||tasks.length!==1||!Number.isSafeInteger(active.progress)||active.progress<0||
       !Number.isSafeInteger(active.target)||active.progress>=active.target)return;
    return {kind:c.kind,query,requiredContract,
      activeContract:{id:active.id,progress:active.progress,target:active.target},
      guidance:active.id===requiredContract
        ? '本人已接主线所需的委托。按现有进度和缺少的条件继续，已有记录无需重复领取。'
        : '主线所需委托与本人在办委托不同。核对在办条件和已知路线。没有可行办法时保留任务，换做安全准备或协作，别反复查相同页面。'};
  }
  return {kind:c.kind,query,guidance};
}

// An offers page can replace the SDK's current RPG rows. Keep a short, read-only
// reference to the last *SDK-observed* personal stage. This hint never enters
// the current facts, executes a query, grants a command, or counts as progress.
function personalStage(definitions) {
  const definition=definitions.find(d=>d?.id==='journal');
  let witness, chapter;
  const uuid = x => typeof x === 'string' ? x.replaceAll('-','').toLowerCase() : '';
  const id = x => typeof x === 'string' && /^[a-z0-9_]{1,64}$/.test(x);
  const fresh = (t,now) => Number.isSafeInteger(t) && t>0 && now>=t && now-t<120000;
  return {
    see(frame, value) {
      const d=value?.data, q=d?.reply?.data;
      if(d?.query!=='journal')return;
      const prev=witness;
      witness=undefined;
      const key=journalScope(frame) && actionScope(frame), now=frame?.nowMs??Date.now();
      const subject=uuid(frame?.facts?.decisionStability?.identity?.[1]);
      chapter=undefined;
      if(key&&q?.filter==='story'){
        const scene=frame.facts.decisionStability;
        const offer=chapterOpportunity(definition,value,{identity:scene.identity,generation:scene.route.generation,world:frame.facts.world.key,now});
        if(offer)chapter={key,offer};
        return;
      }
      if(!key||!/^[0-9a-f]{32}$/.test(subject)||value.failed||d.busy||d.reused||d.phase!=='replied'||d.outcomeUnknown!==false||
        !/^query-[a-zA-Z0-9_-]{1,100}$/.test(d.requestId)||d.partialReply||d.reply?.ok!==true||
        d.reply.dataTruncated||!fresh(d.sentAtMs,now)||!Array.isArray(d.arguments)||
        typeof d.generation!=='string'||d.generation.split(':')[1]!==String(frame.facts.decisionStability.route.generation)||
        q?.type!=='journal'||q.scope!=='self'||q.readOnly!==true||uuid(q.subjectUuid)!==subject||
        q.filter!==d.arguments[0]||q.storageUncertain!==false||q.counts?.sourcesPending!==0||
        !sameSubject(q,subject,frame.facts.world.key)||!progressCounts(q.counts,q.counts.accepted)||!Number.isSafeInteger(q.observedAt)||
        Math.abs(q.observedAt-d.sentAtMs)>5000||!Array.isArray(q.items)||q.items.length>7)return;
      try { if(!d.command||d.command!==definition.command(d.arguments))return; } catch { return; }
      if(q.filter==='mine'){
        const rows=frame.facts.decision?.state?.rpgProgress;
        if(q.items.length!==q.counts.accepted||q.pages!==1||q.total!==q.items.length||!Array.isArray(rows)||
           !matchesContracts(rows,q,subject,frame.facts.world.key,now))return;
        const active=rows.filter(r=>r?.kind==='main');
        const r=active[0], x=q.items.find(i=>i?.sourceSystem==='story');
        if(active.length!==1||!id(r.id)||!id(r.currentStage)||r.phase!=='active'||r.journalState!=='in_progress'||
          !Number.isSafeInteger(r.acceptedAt)||r.acceptedAt<=0||r.observedAt!==q.observedAt||r.issuer||r.blockedBy||r.verified||
          x?.sourceSystem!=='story'||x.sourceId!==r.id||x.stage!==r.currentStage||x.acceptedAt!==r.acceptedAt||
          !sameSubject(r,subject,frame.facts.world.key)||!sameSubject(x,subject,frame.facts.world.key)||
          x.readOnly!==true||x.issuer||x.blockedBy||x.durableConfirmed===false)return;
        const advice=stageAdvice(definitions,x,r,rows);
        witness={key,at:d.sentAtMs,generation:d.generation,id:r.id,stage:r.currentStage,requestId:d.requestId,
          expiresAt:r.expiresAt,observed:q.observedAt,count:q.items.length,
          acceptedAt:r.acceptedAt,next:r.next,advice,contracts:advice?.activeContract?{q,subject}:undefined};
      } else if(q.filter==='available'&&prev?.key===key&&q.counts.accepted===prev.count&&prev.generation===d.generation&&fresh(prev.at,now)&&
          prev.at<d.sentAtMs&&prev.observed<q.observedAt&&prev.requestId!==d.requestId&&q.items.length>0&&
          q.items.every(i=>i?.sourceSystem==='offer'&&i.journalState==='available'&&i.readOnly===true&&
            (i.subjectUuid===undefined||uuid(i.subjectUuid)===subject)&&(i.worldKey===undefined||i.worldKey===frame.facts.world.key))){
        witness={...prev,hidden:true};
      }
    },
    available(frame) {
      if(!chapter)return;
      const now=frame?.nowMs??Date.now(), t=chapter.offer.sentAtMs, state=frame?.facts?.decision?.state;
      if(!journalScope(frame)||actionScope(frame)!==chapter.key||!Number.isSafeInteger(now)||now<t||now-t>=45000||
         !state||state.taskCounts&&state.taskCounts.accepted!==0||
         state.rpgProgress!==undefined&&(!Array.isArray(state.rpgProgress)||
           state.rpgProgress.some(r=>r?.kind==='main'&&r.phase!=='not_started'))){chapter=undefined;return;}
      return {...chapter.offer,accepted:false,guidance:'本人剧情树显示可选章节。尚未报名。按当前权限自主决定，选择后核对本人任务簿。'};
    },
    current(frame) {
      if(!witness?.advice||witness.hidden)return;
      const now=frame?.nowMs??Date.now(),state=frame?.facts?.decision?.state;
      const rows=state?.rpgProgress,active=Array.isArray(rows)?rows.filter(r=>r?.kind==='main'):[];
      const r=active[0];
      if(!journalScope(frame)||actionScope(frame)!==witness.key||!fresh(witness.at,now)||
        !progressCounts(state?.taskCounts,witness.count)||active.length!==1||
        (witness.contracts&&!matchesContracts(rows,witness.contracts.q,witness.contracts.subject,frame.facts.world.key,now))||
        r.id!==witness.id||r.currentStage!==witness.stage||r.observedAt!==witness.observed||
        r.next!==witness.next||r.acceptedAt!==witness.acceptedAt||r.blockedBy||r.issuer||r.verified||
        r.phase!=='active'||r.journalState!=='in_progress'||r.expiresAt&&now>=r.expiresAt||
        witness.expiresAt&&now>=witness.expiresAt){witness=undefined;return;}
      return {chapter:witness.id,stage:witness.stage,sourceRequestId:witness.requestId,
        activeTasks:witness.count,...witness.advice};
    },
    hint(frame) {
      if(!witness?.hidden)return;
      const now=frame?.nowMs??Date.now();
      if(!journalScope(frame)||actionScope(frame)!==witness.key||!fresh(witness.at,now)||
          (witness.expiresAt&&now>=witness.expiresAt)){witness=undefined;return;}
      const state=frame.facts.decision?.state;
      if(!state||state.taskCounts&&!progressCounts(state.taskCounts,witness.count)||
          state.rpgProgress!==undefined&&(!Array.isArray(state.rpgProgress)||state.rpgProgress.some(r=>r?.kind==='main'))){witness=undefined;return;}
      return {historical:true,chapter:witness.id,stage:witness.stage,sourceRequestId:witness.requestId,
        guidance:'可接页仅列新机会，未证明原主线完成或中断。保留原目标。恢复前查本人 journal 的 mine 页，以新回执决定下一步。'};
    }
  };
}

/** A single read on entering an existing continuous game. Only the installed
 * pack understands the journal, updates RPG facts and correlates its response.
 * No timer, chat commands, goal mutation or implicit acceptance. */
export function createJournalResume({config, definitions, tools, injected, read, inspect, eligible, current}) {
  if (config.serverPack !== 'qiandengji' || config.managedGoals || injected ||
      config.autonomy?.mode !== 'continuous' || config.autonomy.readJournalOnResume === false ||
      typeof config.goal !== 'string' || !config.goal.trim() || config.minecraft?.enabled === false || !tools?.some(t => t.name === 'mymc_query') ||
      !Array.isArray(definitions)) return;
  try {
    const def = definitions.find(d => d?.id === 'journal');
    if (typeof def?.matchReply !== 'function' || !def.command(['mine'])) return;
  } catch { return; } // An older pack may not accept the personal filter.
  const stage=personalStage(definitions);
  const checked = new Set();
  const remember = key => {
    checked.add(key);
    while (checked.size > 32) checked.delete(checked.values().next().value);
  };
  let progress;
  const stats = { reads:0, replies:0, unresolved:0 };
  let last;
  const defer = reason => { last = reason; };
  return {
    stats,
    snapshot() { return {...stats, ...(last ? {last} : {})}; },
    hint: stage.hint,
    current: stage.current,
    available: stage.available,
    seen(frame, name, value) {
      if (['mymc_query','mymc_query_receipt'].includes(name)) stage.see(frame,value);
      const d = value?.data;
      if (!frame?.ready || !['mymc_query','mymc_query_receipt'].includes(name) || d?.query !== 'journal'
          || d.arguments?.[0] !== 'mine' || !['replied','sent'].includes(d.phase)) return;
      const key = journalScope(frame);
      if (key) { remember(key); last = 'model-read'; }
    },
    async prepare(frame, signal) {
      const key = journalScope(frame);
      if (progress || signal?.aborted || (key && checked.has(key))) return;
      if (!key) return defer('awaiting-fresh-identity');
      if (!eligible(frame)) return defer('host-busy');
      last = 'checking';
      remember(key);
      progress = true;
      stats.reads++;
      try {
        const input = { query: 'journal', arguments: ['mine'] };
        const limit = AbortSignal.timeout(2500);
        const guard = signal ? AbortSignal.any([signal, limit]) : limit;
        const result = await read(input, guard);
        if (guard.aborted || key !== journalScope(current())) {
          last = 'late-receipt';
          stats.unresolved++;
          return;
        }
        const d = result?.data;
        if (d?.query === 'journal' && d.arguments?.length === 1 && d.arguments[0] === 'mine'
            && d.phase === 'replied' && d.reply?.ok === true && d.outcomeUnknown === false && !result.failed) {
          stage.see(current(), result);
          stats.replies++;
          last = 'verified';
        } else { stats.unresolved++; last = 'unconfirmed'; }
        try { inspect?.('mymc_query', input, result); } catch { /* observer is optional */ }
      } catch {
        // No replay after a timeout or disconnect. The published SDK keeps the
        // original receipt; the model can inspect its own journal explicitly.
        stats.unresolved++;
        last = 'unconfirmed';
      } finally { progress = false; }
    },
  };
}
export function journalScope(frame) {
  const {facts:f,execution:e,goal:g,nowMs=Date.now()} = frame ?? {};
  const d = f?.decisionStability;
  if (!frame?.ready || !g?.id || g.activation !== 'armed' || g.phase !== 'active' ||
      !e?.run || e.phase !== 'started' || !Number.isSafeInteger(e.generation) ||
      !f?.world?.key || !Array.isArray(d?.identity) || !d.identity[0] || !d.identity[1] ||
      !Number.isSafeInteger(d.route?.generation) || !Number.isSafeInteger(d.sampledAtMs) ||
      d.sampledAtMs > nowMs || nowMs-d.sampledAtMs > 3500 || !(d.health > 0)) return;
  return JSON.stringify([e.run,e.generation,d.identity,d.route.generation,f.world.key,g.id]);
}

/** Optional server-pack access; no identity, password or HTTP protocol is implemented here. */
export async function qiandengjiAccess(config) {
  if (!config.qiandengjiAccess) return null;
  if (config.serverPack !== 'qiandengji') throw Error('QIANDENGJI_SERVER_PACK_REQUIRED');
  const directory = config.qiandengjiAccess.directory;
  if (typeof directory !== 'string' || !isAbsolute(directory)) throw Error('PRIVATE_ACCESS_DIRECTORY_REQUIRED');
  let portal;
  try { portal = await import('agent-mc-qiandengji/portal'); }
  catch { throw Error('QIANDENGJI_PORTAL_PACKAGE_REQUIRED'); }
  return new portal.QiandengjiPortalAccess({directory:resolve(directory)});
}

export async function readPrivateFile(file, maxBytes = 65536) {
  if (typeof file !== 'string' || !isAbsolute(file)) throw Error('PRIVATE_FILE_ABSOLUTE_PATH_REQUIRED');
  const info = await lstat(file);
  if (!info.isFile() || info.isSymbolicLink() || info.size < 1 || info.size > maxBytes
    || process.platform !== 'win32' && (info.mode & 0o077)) throw Error('PRIVATE_FILE_REQUIRED');
  return readFile(file, 'utf8');
}

/** The caller must use these exact settings, including the private login config. */
export async function verifyQiandengjiConnection(access, minecraft) {
  if (!access) return;
  const settings = await access.connectionSettings();
  for (const key of ['host','port','version','username','auth','loginConfigFile']) {
    if (minecraft?.[key] !== settings[key]) throw Error('QIANDENGJI_IDENTITY_BINDING_MISMATCH');
  }
}

/** Whitelist server metadata; the API's ready state never claims a live game connection. */
export function publicAccessState(value, gameReady = false) {
  if (!value) return null;
  const states = ['missing','identity_saved','ready','not_created','pending','unknown','awaiting_game_bridge'];
  return {username:/^ag_[A-Za-z0-9_]{1,13}$/.test(value.username ?? '') ? value.username : null,
    state:states.includes(value.state) ? value.state : 'unknown',
    identitySaved:value.identitySaved === true, gameAccountCreated:value.gameAccountCreated === true,
    checkedAt:typeof value.checkedAt === 'string' && /^\d{4}-\d\d-\d\dT[\d:.+-]+Z?$/.test(value.checkedAt)
      && Number.isFinite(Date.parse(value.checkedAt)) ? value.checkedAt : null,
    gameReady:gameReady === true};
}

/** Explicit local setup only. Binding stages the next load; it never reloads a host or enables play. */
export async function runJoin(argv, output = line => console.log(line)) {
  const [action, ...rest] = argv;
  if (action === '--help' || action === 'help') {
    output('Usage: dsh-minecraft-join prepare|status|import|bind --config-file <absolute private agent.json> [--invite-url-file <private file> --username ag_Name] [--identity-file <existing private identity.json>]\nNo game, model, host restart or automatic connection. Credentials stay in the server pack\'s private identity file.');
    return;
  }
  if (!['prepare','status','import','bind'].includes(action) || rest.length % 2) throw Error('INVALID_JOIN_ARGUMENTS');
  const args = {};
  const allowed = new Set(['--config-file', ...(action === 'prepare' ? ['--invite-url-file','--username'] : []),
    ...(action === 'import' ? ['--identity-file'] : [])]);
  for (let i = 0; i < rest.length; i += 2) {
    if (!allowed.has(rest[i]) || Object.hasOwn(args,rest[i]) || !rest[i+1] || rest[i+1].startsWith('--')) throw Error('INVALID_JOIN_ARGUMENTS');
    args[rest[i]] = rest[i+1];
  }
  const file = args['--config-file'], original = await readPrivateFile(file);
  const config = JSON.parse(original), access = await qiandengjiAccess(config);
  if (!access) throw Error('QIANDENGJI_ACCESS_CONFIG_REQUIRED');
  // Serialize separate CLI processes before touching the shared official identity.
  // A stale lock is retained for operator inspection after a crash, never stolen.
  const lock = await open(file + '.join.lock', 'wx', 0o600);
  try {
    await lock.writeFile(JSON.stringify({pid:process.pid,startedAt:new Date().toISOString()}) + '\n');
    let state, backup = null;
    if (action === 'prepare') {
      const saved = await access.state();
      const inviteUrl = !saved.identitySaved && args['--invite-url-file']
        ? (await readPrivateFile(args['--invite-url-file'],8192)).trim() : undefined;
      state = await access.prepare({inviteUrl, username:args['--username']});
    } else if (action === 'import') state = await access.importIdentity(args['--identity-file']);
    else if (action === 'status') state = await access.status();
    else {
      const settings = await access.connectionSettings();
      const stateNow = await access.state();
      // A body directory with prior history belongs to that exact role and realm.
      if (config.minecraft?.username && ['username','host','port'].some(key => config.minecraft[key] !== settings[key]))
        throw Error('EXISTING_BODY_IDENTITY_CONFLICT');
      if (await readFile(file,'utf8') !== original) throw Error('CONFIG_CHANGED_DURING_BIND');
      backup = file + '.before-join-' + randomUUID() + '.json';
      const backupHandle = await open(backup,'wx',0o600);
      try { await backupHandle.writeFile(original); } finally { await backupHandle.close(); }
      const temp = file + '.' + randomUUID() + '.tmp';
      try {
        const handle = await open(temp,'wx',0o600);
        try { await handle.writeFile(JSON.stringify({...config, startPaused:true,
          qiandengjiAccess:{...config.qiandengjiAccess,bindingId:randomUUID()},
          minecraft:{...config.minecraft,...settings}},null,2) + '\n'); } finally { await handle.close(); }
        await rename(temp,file);
      } finally { await unlink(temp).catch(()=>{}); }
      state = stateNow;
    }
    output(JSON.stringify({...publicAccessState(state), action, stagedForNextLoad:action === 'bind',
      ...(backup ? {backupFile:backup} : {}), gameConnections:0, modelRequests:0}));
  } finally { await lock.close(); await unlink(file + '.join.lock'); }
}

