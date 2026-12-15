// An unverified join request can only ask for verification. A fresh, explicit
// model action with the SDK permit is still necessary to join. No timer or retry.
import {ACCEPT,invitationPair} from './party.mjs'
const exact=(a)=>a?.action==='run'&&a.command===ACCEPT&&Object.keys(a).every(k=>k==='command'||k==='action')
const safe=s=>s?.context&&!s.denied&&!s.blocked&&s.f?.position&&!s.route?.fighting&&!s.route?.windowOpen&&
 Number.isSafeInteger(s.party?.noticeAt)&&s.now>=s.party.noticeAt&&s.now-s.party.noticeAt<60000
const key=s=>JSON.stringify([s.context,s.party.noticeAt])
const canRestore=s=>s?.context&&s.context.length>0&&s.attention==='idle'&&!s.denied&&!s.blocked&&
 !s.recoveryOnly&&s.afterDeath!=='pending'&&s.afterDeath!=='verify'&&s.health>=16&&s.food>=10&&
 s.f?.position?.length===3&&s.f.position.every(Number.isFinite)&&s.route?.fighting===false&&
 s.route?.windowOpen===false&&s.route?.cursorOccupied===false&&!s.route?.hold&&!s.route?.environment&&
 Number.isSafeInteger(s.now)&&!s.party?.verifyNotice
export function replyReadValid(s,reply){
 return !!reply&&safe(s)&&canRestore(s)&&!!s.owner&&s.owner===reply.owner&&
   s.context===reply.context&&s.party.noticeAt===reply.notice&&s.party.phase==='trial'&&
   s.party.replyAttempted===true&&s.party.partnerReady===true&&s.party.peer===reply.peer&&
   s.party.gather?.confirmed===true&&s.party.gather.leaderName===reply.peer&&
   s.party.gather.at===reply.notice&&s.party.gather.goal==='arena'&&!s.party.permit&&
   !s.party.afterTravel&&!s.party.replyPermit&&Number.isSafeInteger(reply.at)&&
   s.now>=reply.at&&s.now-reply.at<10000&&s.now-reply.notice<48000&&!s.route?.risks?.length
}
export function inviteCheck(){
 let active,last,autoAt,resumeAt,lastReceipt,preNotice
 const restored=new Set()
 const remember=k=>{restored.add(k);if(restored.size>32)restored.delete(restored.values().next().value)}
 return {
  reset(){active=undefined;preNotice=undefined},
  // One pair of read-only checks per authenticated connection. A reconnect
  // loses local notices. Follow only the personal status, with one roster
  // for an existing team OR one read-only plan for an unexpired invitation.
  seen(s){if(s?.context)remember(s.context)},
  resume(s){
    if(!canRestore(s)||active||restored.has(s.context))return false
    if(s.party){remember(s.context);return false}
    if(resumeAt!==undefined&&s.now-resumeAt<45000)return false
    active={key:s.context,start:s.now,phase:'status',why:'resume'}
    return true
  },
  // Only an addressed online notice creates a read opportunity. Never
  // dispatch an action, reuse its embedded command, or retry an unknown read.
  observe(s){
    const why=s?.party?.verifyNotice
    if(why==='receipt'){
      if(active||!safe(s)||s.party.phase!=='check-only'||lastReceipt===key(s)||
         !(s.health>=16)||!(s.food>=10)||s.afterDeath==='verify'||s.route?.cursorOccupied)return false
      remember(s.context)
      lastReceipt=key(s)
      active={key:lastReceipt,start:s.now,phase:'receipt',why}
      return true
    }
    if(active||!['invite','gather'].includes(why)||!safe(s)||s.party.phase!=='status'||key(s)===last||
       !(s.health>=16)||!(s.food>=10)||s.afterDeath==='verify'||s.route?.cursorOccupied||
       autoAt!==undefined&&s.now-autoAt<45000)return false
    remember(s.context)
    preNotice=undefined
    last=key(s);autoAt=s.now
    active={key:last,start:s.now,phase:'status',why,arenaLeader:s.party.gather?.goal==='arena'?s.party.gather.leaderName:undefined}
    return true
  },
  // A verified voluntary guild lookup satisfies only the first read.
  // Continue with the missing roster, under the original ten-second budget.
  afterStatus(s,at,leader,requestId){
    if(active||!safe(s))return false
    // A cached reply from before this notice consumed the automatic status
    // slot. Only a *different*, independently verified host lookup can supply
    // the missing evidence. Never renew the original deadline or send status.
    const cached=preNotice
    preNotice=undefined
    const continuation=cached&&cached.key===key(s)&&cached.owner===s.owner&&s.owner&&
      cached.leader===leader&&requestId&&cached.requestId!==requestId&&at>=cached.start&&
      s.now-cached.start<10000&&last===cached.key
    if((last===key(s)&&!continuation)||s.party.phase!=='roster'||s.party.peer!==leader||
       s.party.gather?.leaderName!==leader||s.party.gather?.at!==s.party.noticeAt||s.party.gather?.goal!=='arena'||
       s.party.gather.confirmed||s.party.partnerReady||!Number.isSafeInteger(at)||at<s.party.noticeAt||
       s.now<at||s.now-at>=10000||!continuation&&autoAt!==undefined&&s.now-autoAt<45000)return false
    remember(s.context)
    last=key(s)
    if(!continuation)autoAt=s.now
    active={key:last,start:continuation?cached.start:at,phase:'roster',why:'gather',arenaLeader:leader}
    return true
  },
  // The native reply rechecked status and roster. Recover only the missing
  // trial read while the original notice still has a full dispatch window.
  afterReply(s,reply){
    if(active||!replyReadValid(s,reply))return false
    active={key:key(s),start:reply.at,phase:'trial',why:'gather',leader:reply.peer,reply}
    return true
  },
  request(s,a){
    if(!safe(s)||!exact(a)||!['status','plan'].includes(s.party.phase)||key(s)===last)return false
    last=key(s)
    active={key:last,start:s.now,phase:s.party.phase}
    return true
  },
  get pending(){return !!active},
  // Finish distinct, already projected reads within the same accepted turn.
  // A slow model may take longer than the entire check budget between steps.
  // Do not sleep, poll, advance on "sent", or extend the original deadline.
  async readChain(s, current, read) {
    const first=active
    for(let n=0;n<3&&active;n++){
      const item=active
      let confirmed=false
      await this.tick(s,async input=>{
        const reply=await read(input,s,item.reply),d=reply?.data
        confirmed=!reply?.failed&&!d?.busy&&!d?.reused&&d?.query===input.query&&
          typeof d.requestId==='string'&&!!d.requestId&&d.phase==='replied'&&
          d.outcomeUnknown===false&&d.reply?.ok===true
        return reply
      })
      if(!confirmed||!active||first.why!=='gather'||active.key!==first.key||
         active.start!==first.start||item===active||!['roster','trial'].includes(active.phase))return
      const next=current()
      if(!next||next.context!==s.context){active=undefined;return}
      // For a worker proxy the new snapshot may arrive on a later step.
      // Leave the unsent phase alone until then. tick() owns expiry and admission.
      if(next.party?.phase!==active.phase)return
      s=next
    }
  },
  async tick(s,read){
    const item=active
    if(!item)return
    if(item.why==='resume'){
      const status=item.phase==='status'
      if(!canRestore(s)||item.key!==s.context||s.now<item.start||s.now-item.start>=10000||
         s.party?.noticeAt!==undefined||status&&s.party){active=undefined;return}
      if(!status&&!s.party)return // wait only for the original read to be projected
      active=undefined
      if(item.phase==='plan'){
        const v=s.party,n=v.names
        if(v.phase!=='plan'||v.pair!==item.pair||v.peer!==item.peer||v.partnerReady||
           !Number.isSafeInteger(v.at)||v.at<item.start||v.at>s.now||s.now-v.at>3500||s.now>=item.until||
           !Array.isArray(n)||n.length!==2||n[0]!==item.peer||n[0]===n[1]||
           !n.every(name=>typeof name==='string'&&/^[a-zA-Z0-9_]{3,16}$/.test(name)))return
        try{await read({query:'party.plan',arguments:[...n]})}catch{} // no retries
        return
      }
      if(!status&&(!['roster','meet-team'].includes(s.party.phase)||s.party.partnerReady||
          s.party.peer!==item.peer||s.party.at<item.start))return
      if(status){remember(s.context);resumeAt=s.now}
      try{
        const query=status?'party.status':'party.roster'
        const r=await read({query}),d=r?.data,p=d?.reply?.data
        if(!status||r?.failed||d?.busy||d?.reused||d?.phase!=='replied'||d.query!==query||
           !d.requestId||d.outcomeUnknown!==false||d.reply?.ok!==true||d.reply.dataTruncated||!p)return
        const pair=invitationPair(p)
        if(pair){
          const remaining=Math.min(10,p.pendingInvite.expiresInSeconds-1)
          if(remaining>0)active={...item,phase:'plan',peer:p.pendingInvite.inviter,pair,until:s.now+remaining*1000}
          return
        }
        if(!p.inParty||p.type!=='party'||
           p.queryOnly!==true||p.sessionOnly!==true||p.memberCount!==2||p.members?.length!==2||
           !p.members.every(m=>m.online===true)||!p.members.some(m=>m.uuid===p.selfUuid))return
        const peer=p.members.find(m=>m.uuid!==p.selfUuid)
        if(peer?.name)active={...item,phase:'roster',peer:peer.name}
      }catch{} // never retry an indeterminate read
      return
    }
    if(!safe(s)||item.key!==key(s)||s.now<item.start||s.now-item.start>=10000){active=undefined;return}
    if(item.reply&&!replyReadValid(s,item.reply)){active=undefined;return}
    if(item.why==='receipt'){
      active=undefined
      if(s.party.phase!=='check-only'||s.party.verifyNotice!=='receipt'||!(s.health>=16)||
         !(s.food>=10)||s.afterDeath==='verify'||s.route?.cursorOccupied)return
      try{await read({query:'party.status'})}catch{} // no retries, never a write
      return
    }
    if(item.phase!=='status'&&s.party.phase==='status')return
    if(item.why&&(!(s.health>=16)||!(s.food>=10)||s.afterDeath==='verify'||s.route?.cursorOccupied)){active=undefined;return}
    if(item.phase==='roster'&&item.why==='gather'&&item.arenaLeader&&s.party.phase==='plan'&&
       s.party.invitedToArena&&s.party.peer===item.arenaLeader&&s.party.names?.[0]===item.arenaLeader)
      item.phase='plan'
    if(item.phase==='trial'){
      if(s.party.phase==='roster')return // Wait for the SDK's roster projection.
      active=undefined
      if(item.why!=='gather'||s.party.phase!=='trial'||!s.party.partnerReady||
         s.party.gather?.goal!=='arena'||!s.party.gather.confirmed||s.party.gather.leaderName!==item.leader||
         s.party.peer!==item.leader||s.party.gather.at!==s.party.noticeAt)return
      try{await read({query:'trial.status'})}catch{} // no action or retry
      return
    }
    if(item.phase!==s.party.phase){active=undefined;return}
    const status=item.phase==='status'
    if(status&&item.why&&s.party.verifyNotice!==item.why){active=undefined;return}
    const roster=item.phase==='roster'
    const input=status?{query:'party.status'}:roster?{query:'party.roster'}:{query:'party.plan',arguments:s.party.names}
    active=undefined // before dispatch, even on cancellation or an unknown reply
    if(roster&&(!s.party.gather||s.party.gather.confirmed))return
    if(!status&&!roster&&(!Array.isArray(input.arguments)||input.arguments.length!==2))return
    try{
      const r=await read(input)
      const d=r?.data
      if(status&&item.why==='gather'&&item.arenaLeader&&s.owner&&last===item.key&&d?.reused===true&&
        !r.failed&&!d.busy&&!d.partialReply&&d.query===input.query&&d.phase==='replied'&&d.outcomeUnknown===false&&
        d.reply?.ok===true&&!d.reply.dataTruncated&&typeof d.requestId==='string'&&d.requestId&&
        Number.isSafeInteger(d.sentAtMs)&&d.sentAtMs>0&&d.sentAtMs<s.party.noticeAt)
        preNotice={key:item.key,start:item.start,owner:s.owner,leader:item.arenaLeader,requestId:d.requestId}
      if(roster&&item.why==='gather'&&s.party.gather?.goal==='arena'&&s.party.gather.leaderName===s.party.peer&&
         last===item.key&&!r?.failed&&!d?.busy&&!d?.reused&&d?.query===input.query&&
         typeof d.requestId==='string'&&d.phase==='replied'&&d.outcomeUnknown===false&&d.reply?.ok===true)
        active={...item,phase:'trial',leader:s.party.gather.leaderName}
      if(status&&last===item.key&&!r?.failed&&!d?.busy&&!d?.reused&&d?.query===input.query&&
        typeof d.requestId==='string'&&['sent','replied'].includes(d.phase))
        active={...item,phase:item.why==='gather'?'roster':'plan'}
    }catch{}
  }
 }
}
