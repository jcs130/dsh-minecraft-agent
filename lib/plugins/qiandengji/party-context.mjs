// Project the installed SDK's verified choices into the current DSH turn.
// No chat parsing, synthetic notices, goal edits or separate decision loop.
import {journalScope} from '../qiandengji-access.mjs'
import {actionScope} from '../harness-context.mjs'
import {publicQuery,readPartyQuery} from './party-selectors.mjs'
import {inviteCheck,replyReadValid} from './invite-check.mjs'
import {ACCEPT,TRAVEL,isMeeting,verifiedGatherStatus} from './party.mjs'
import {replyArgs,replyPrompt} from './party-reply.mjs'

// The plan has already been checked against the signed-in player. Do not
// present a second status read as the next step, especially to a slow model.
// No action, invitation, consent or acknowledgement is synthesized here.
export function invitationDecision(v) {
  if (!v?.permit || v.command !== ACCEPT || !['decide', 'recheck'].includes(v.phase)) return ''
  const state = v.phase === 'decide'
    ? '本人的有效邀请、邀请人和双方在线状态已核对。'
    : '邀请核验已过短时效。选择接受时会先用原决策重新核验，任何变化都会取消提交。'
  return state + '现在自主决定一次。愿意且安全时可以直接选本次接受选项，无需重查名单或计划。暂缓或谢绝时保留主线，有可达且获准的通道再简短说明一次。不用重复邀请或喊话。只有提交后再核对本人是否真的入队。'
}

// Positional context for a deliberate recheck. Never a route, an estimated
// current leader location or a substitute for a fresh trial.status response.
export function lastLandingReference(v, here, worldKey, now) {
  const last=v?.lastLanding
  if(!last || v.phase!=='approach'||!v.refreshRequired||v.gather?.confirmed!==true||
     v.gather.goal!=='arena'||!v.partnerReady||v.command!==TRAVEL||!v.permit||
     !worldKey||last.worldKey!==worldKey||!Number.isSafeInteger(now)||!Number.isSafeInteger(last.observedAt)||
     now-last.observedAt<15000||now-last.observedAt>=45000||
     !Array.isArray(last.point)||last.point.length!==3||!last.point.every(Number.isSafeInteger)||
     !Array.isArray(here)||here.length!==3||!here.every(Number.isFinite))return ''
  const [x,,z]=last.point
  return '本人 '+Math.floor((now-last.observedAt)/1000)+' 秒前的试炼回执中，入口传送落点 '+
    JSON.stringify(last.point)+'，相对当前位置 ΔX '+Math.round(x-here[0])+'、ΔZ '+Math.round(z-here[2])+
    '。仅为地标参考，不能据此推断队长位置、直线可走或已有入场资格。若自愿前往，选择前往选项会先重新核验。'
}

// A native notice may be recorded while the previous turn is finishing.
// Only the current pack's authenticated, bounded projection can shorten a rest.
export function partyNoticeAt(v,now) {
  if (!Number.isSafeInteger(v?.at) || v.at>now || now-v.at>3500 ||
      !Number.isSafeInteger(v.noticeAt) || v.noticeAt>v.at || now-v.noticeAt>=60000)return
  if(v.phase==='status' && v.verifyNotice==='invite')return v.noticeAt
  if(v.gather?.at!==v.noticeAt || !v.gather.leaderName)return
  if(v.phase==='status' && v.verifyNotice==='gather' || v.phase==='roster' && v.peer===v.gather.leaderName ||
     v.partnerReady===true && v.gather.confirmed===true && ['trial','approach','bridge','platform','meet-team','travel-mana'].includes(v.phase))return v.noticeAt
}

// A suggestion to the SDK planner, not an activity loop. Only the personal
// two-player roster can promote an inspection to a collaboration opportunity.
export function partyOption(v, now, canAct) {
  if (!v || !Number.isSafeInteger(v.at) || now < v.at || now - v.at > 3500) return
  const value=v.gather || (Number.isSafeInteger(v.noticeAt) && now>=v.noticeAt && now-v.noticeAt<60000) ? 10 : 8
  const base={id:'peer/party',available:true,value}
  if(v.phase==='travel-mana' && v.travel?.reason==='travel_mana_required')return {...base,kind:'prepare'}
  if(['status','plan','roster','trial','check-only'].includes(v.phase))return {...base,kind:'inspect'}
  if(['decide','recheck'].includes(v.phase))return canAct
    ? {...base,kind:'prepare',value:10} : undefined
  if(!['meet-team','bridge','platform','approach'].includes(v.phase))return
  const ready=v.partnerReady===true && (!v.gather || v.gather.confirmed===true)
  if(!ready || (!canAct && ['meet-team','approach'].includes(v.phase)))return {...base,kind:'inspect'}
  return {...base,kind:'cooperate',partnerReady:true}
}

export function partyContext({tools,current,eligible,read,actionSupport,selectors}) {
  const tool=name=>tools.some(t=>t.name===name)
  if(!tool('mymc_query'))return
  const writes=actionSupport&&tool('mymc_command')
  const pending=inviteCheck()
  const stats={mode:writes?'guarded':'read-only',reads:0,replies:0,unresolved:0}
  let inflight, voluntary, settled, replyRead, epoch=0
  function sample(frame) {
    const context=journalScope(frame), now=frame?.nowMs??Date.now()
    if(!context||!eligible(frame))return
    const {decisionStability:d,partyOpportunity:v}=frame.facts
    if(!(d.health>=16&&d.food>=10)||d.route?.fighting!==false||d.route?.windowOpen!==false||
       d.route?.cursorOccupied!==false||d.route.hold||d.route.environment||d.route.task||
       d.position?.length!==3||!d.position.every(Number.isFinite))return
    const party=Number.isSafeInteger(v?.at)&&now>=v.at&&now-v.at<=3500?v:undefined
    if(v&&!party)return
    return {context,owner:actionScope(frame),now,health:d.health,food:d.food,attention:'idle',route:d.route,f:{position:d.position},party}
  }
  return {
    stats,
    get pending(){return pending.pending || !!inflight},
    reset(){epoch++;replyRead=voluntary=undefined;pending.reset()},
    // Bind the lost read to the exact choice, life, goal and event. Do not
    // retain message text, renew the gathering or reuse a command permit.
    captureReply(frame,args){
      if(!writes||!tool('mymc_chat')||!replyArgs(args)||inflight||pending.pending)return
      const s=sample(frame),v=s?.party
      if(!s?.owner||!v?.permit||v.phase!=='approach'||v.command!==TRAVEL||v.replyPermit!==args.partyPermit||
         !v.partnerReady||v.gather?.goal!=='arena'||!v.gather.confirmed||v.peer!==v.gather.leaderName||
         !Number.isSafeInteger(v.noticeAt)||partyNoticeAt(v,s.now)!==v.noticeAt)return
      const stamp=epoch,id=v.replyPermit
      const entry={owner:s.owner,context:s.context,notice:v.noticeAt,peer:v.peer,at:s.now}
      let consumed=false
      return value=>{
        if(consumed)return
        consumed=true
        const d=value?.data
        if(epoch===stamp&&!value?.failed&&d?.channel==='party'&&d.status==='client_submitted'&&
           d.localAttemptId===id&&d.recipientConfirmed===false&&d.retryable===false&&
           !d.outcomeUnknown&&!d.partialReply&&!d.reused&&!d.busy)replyRead=entry
      }
    },
    request(args){
      if(inflight || !writes)return false
      const view=sample(current())
      return !!view && pending.request(view,args)
    },
    activity({action}={}) {
      const view=sample(current())
      const option=partyOption(view?.party,view?.now,writes && !!view?.party?.permit)
      if(!option)return
      // Do not replace the current goal/stage or attribute an unrelated walk
      // to a group simply because another player sent an invitation.
      return { supplemental:true, options:[option],
        ...(action?.args?.partyPermit ? {goalOptionId:null} : {}) }
    },
    seen(frame,name,value) {
      if(!['mymc_query','mymc_query_receipt'].includes(name)||value?.data?.query!==selectors.invitation)return
      const context=journalScope(frame)
      voluntary=undefined
      if(!context)return
      pending.seen({context})
      const v=frame.facts.partyOpportunity, owner=actionScope(frame), d=value.data
      const scene=frame.facts.decisionStability, now=frame.nowMs??Date.now()
      if(!owner||inflight||pending.pending||name!=='mymc_query'||v?.gather?.goal!=='arena'||
         !['roster','status'].includes(v.phase)||partyNoticeAt(v,now)!==v.noticeAt||!Number.isSafeInteger(v.noticeAt)||
         !Number.isSafeInteger(d.sentAtMs)||d.sentAtMs<v.noticeAt||d.sentAtMs>now||now-d.sentAtMs>=10000||
         typeof d.generation!=='string'||d.generation.split(':')[1]!==String(scene.route.generation)||
         !verifiedGatherStatus(value,scene.identity[1],v.gather.leaderName))return
      voluntary={owner,notice:v.noticeAt,leader:v.gather.leaderName,at:d.sentAtMs,requestId:d.requestId}
    },
    // The engine can return a command receipt before the first position and
    // entity update. Yield this step once to the existing SDK stream. Never
    // query, claim arrival or send anything from this wait.
    async waitForView({read:frame,delay,signal}) {
      if(!writes||signal?.aborted||inflight||pending.pending)return
      const first=frame(), start=sample(first), at=start?.party?.submittedAt
      if(!start?.party?.afterTravel||!Number.isSafeInteger(at)||at<=0||
         start.now<at||start.now-at>=900||!start.party.partnerReady)return
      const revision=first.goal.revision, peer=start.party.peer
      if(at===settled)return
      settled=at
      stats.viewWaits=(stats.viewWaits??0)+1
      let v=start
      for(let i=0;i<9&&v.now-at<900;i++){
        await delay(Math.min(100,900-(v.now-at)),signal)
        if(signal?.aborted)return
        const live=frame()
        if(!live||live.goal?.revision!==revision)return
        v=sample(live)
        if(!v||v.context!==start.context||v.now<start.now||!v.party?.afterTravel||
          v.party.submittedAt!==at||v.party.peer!==peer||!v.party.partnerReady||
          v.health!==start.health||v.food!==start.food)return
      }
    },
    async prepare(frame,signal,uninterrupted=()=>true) {
      const previous=voluntary,reply=replyRead
      voluntary=replyRead=undefined
      if(inflight||signal?.aborted||!uninterrupted())return false
      const start=sample(frame)
      if(!start){pending.reset();return false}
      if(previous&&previous.owner===actionScope(frame)&&previous.notice===start.party?.noticeAt)
        pending.afterStatus(start,previous.at,previous.leader,previous.requestId)
      if(!pending.pending&&!pending.observe(start)&&!pending.afterReply(start,reply)&&!pending.resume(start))return false
      const revision=frame.goal.revision
      const live=()=>{
        if(signal?.aborted||!uninterrupted())return
        const fresh=current()
        if(fresh?.goal?.revision!==revision)return
        const view=sample(fresh)
        if(view?.context===start.context)return view
      }
      const s=live()
      if(!s){pending.reset();return false}
      inflight=true
      let attempted=false
      try{
        await pending.readChain(s,live,async (input,_sample,origin)=>{
          const currentView=live()
          if(!currentView||origin&&!replyReadValid(currentView,origin))return
          attempted=true
          stats.reads++
          let reply
          try{reply=await readPartyQuery(input,selectors,q=>read(q,signal))}
          finally{
            const d=reply?.data
            if(!reply?.failed&&!d?.busy&&!d?.reused&&d?.query===input.query&&d?.requestId&&
               d.phase==='replied'&&d.outcomeUnknown===false&&d.reply?.ok===true)stats.replies++
            else stats.unresolved++
          }
          return reply
        })
        return attempted
      }finally{
        inflight=false
        if(signal?.aborted||!uninterrupted())pending.reset()
      }
    },
    text() {
      const frame=current(), view=sample(frame), v=view?.party
      if(!v)return ''
      const result={phase:v.phase,peer:v.peer,onlineRoster:v.partnerReady===true}
      if(v.gather)result.gather={goal:v.gather.goal??'here',confirmed:v.gather.confirmed===true}
      if(v.phase==='status'||v.phase==='check-only')result.read={query:'party.status'}
      if(v.afterTravel)result.decision='刚尝试了队伍行程。出发前距离已失效。按当前同世界所见与本人新回执判断是否会合，不能重发或声称已入场。'
      if(v.phase==='plan')result.read={query:'party.plan',arguments:v.names}
      if(v.phase==='roster')result.read={query:'party.roster'}
      if(v.phase==='trial')result.read={query:'trial.status'}
      if(result.read)result.read.query=publicQuery(result.read.query,selectors)
      if(v.replyAttempted)result.reply='本次队聊已尝试，按原回执核实，不重发。不能据此认定已出发或对方已收到。'
      if(v.separateWorlds)result.separateWorlds=true
      else if(Number.isFinite(v.distance))result.peerDistance=v.distance
      if(v.travel)result.travel=v.travel
      if(writes&&v.lastLanding)result.landmark=lastLandingReference(v, view.f.position, frame.facts.world?.key, view.now)||undefined
      if(v.phase==='travel-mana')result.decision='本人魔力不足，暂时不能传送。入口坐标仅供定位。可先补给或推进安全任务，恢复后若仍有意再查本人试炼与队伍，不重复查空状态。'
      if(v.phase==='bridge')result.point=v.point
      if(v.preparation)result.preparation=v.preparation
      if(writes&&tool('mymc_chat'))result.partyReply=replyPrompt(v)
      if(writes&&v.phase!=='travel-mana'&&v.permit&&(v.command===ACCEPT||v.command===TRAVEL||isMeeting(v.command)))
        result.choice={tool:'mymc_command',args:{action:'run',command:v.command,partyPermit:v.permit}}
      if (result.choice && invitationDecision(v)) result.decision = invitationDecision(v)
      if (result.choice && v.phase === 'approach' && v.gather?.confirmed)
        result.decision = '队长约在试炼入口。若决定现在同行，先选择本次行程，等实到后再告知会合情况。出发前会重新核对本人队伍、在线名单与试炼状态，任一项变化都停止。也可继续主线或暂缓，队聊不代表已出发。'
      return JSON.stringify({...result,guide:'由你决定是否同行。优先脱险，保留本人任务。read 只用 mymc_query。仅有 choice 时可按原样选择一次。partyReply 只供自愿回复，不能代替入队或出发。未知不重发。同队、到台和共同入场分别需要本人回执。'})
    }
  }
}
