// Narrow, server-specific read selectors. Only the SDK's correlated ServerQueryLane may call the parsers.
import {randomUUID,createHash} from 'node:crypto'
import {mkdirSync,writeFileSync,existsSync,readdirSync,readFileSync} from 'node:fs'
import {join} from 'node:path'
import {Cooperation} from './cooperation.mjs'
import {PARTY_CHAT,replyArgs} from './party-reply.mjs'
import {QIANDENGJI_SERVER_QUERIES} from 'agent-mc-qiandengji'
const trialStatus=QIANDENGJI_SERVER_QUERIES.find(x=>x.id==='trial.status')
const name=x=>typeof x==='string'&&/^[A-Za-z0-9_]{3,16}$/.test(x)
const uuid=x=>typeof x==='string'&&/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/.test(x)&&x!=='00000000-0000-0000-0000-000000000000'
const obj=x=>x&&typeof x==='object'&&!Array.isArray(x)
export const ACCEPT='/mycli guild party accept', TRAVEL='/mycli goto arena'
const PARTY='/mycli guild party status --json',ROSTER='/mycli social party status --json'
const noArgs={minItems:0,maxItems:0,items:{type:'string'}}
function json(text,tag){
 if(typeof text!=='string'||text.length>65536||!text.startsWith(tag+' {')||/[\r\n]/.test(text))return
 // Match the exact rendered roster suffix also accepted by Cooperation.observe.
 if(tag==='MC_PARTY_STATE')text=text.replace(/ ⟨点击(?:「[^」\r\n]{0,30}」)?→打开链接 https?:\/\/[^⟨⟩\r\n]+⟩$/u,'')
 if(!text.endsWith('}'))return
 try{const r=JSON.parse(text.slice(tag.length+1));if(obj(r))return r}catch{}
}
const difficulty=x=>['normal','adventure','apocalypse'].includes(x)?x:undefined
const forSelf=(r,me)=>r?.schemaVersion===1&&(r.recipient===undefined||r.recipient===me.name)&&
  (r.worldKey===undefined||r.worldKey===me.world)&&(!me.worldUuid||r.worldUuid===undefined||me.worldUuid===r.worldUuid)&&
  [r.selfUuid,r.subjectUuid].every(x=>x===undefined||x===me.uuid)
function selfAtAssembly(a,phase,s,me,now){
 if(!forSelf(a,me)||a.groupRule!=='party_on_platform'||a.phase!==phase||a.runStarted!==false||
    a.activityType!==undefined&&a.activityType!=='trial_tower'||a.partyId!==undefined&&a.partyId!==s.status.partyId||
    a.expiresAt!==undefined&&(!Number.isSafeInteger(a.expiresAt)||now>=a.expiresAt)||
    !Array.isArray(a.members)||a.members.length!==2||!s.status.members.every(x=>a.members.some(y=>y?.uuid===x.uuid)))return
 return a.members.find(x=>x.uuid===me.uuid)
}
// Bounded personal hints only. Never turn gear or difficulty into an admission.
function preparation(source,r,now,preview,member){
 const result={source,at:preview?.at??now}
 const missing=preview?.missing??member?.missingEquipment??r.missingEquipment
 if(Array.isArray(missing)&&missing.length<=16&&missing.every(x=>typeof x==='string'&&/^[\p{L}\p{N} _.:()（）＋、-]{1,64}$/u.test(x)&&x.trim()))
   result.missing=[...new Set(missing)]
 const level=difficulty(preview?.difficulty??(member?r.assembly?.difficulty:undefined)??r.selectedDifficulty??r.difficulty)
 const recommended=difficulty(r.recommendedDifficulty)
 if(level)result.difficulty=level
 if(recommended)result.recommendedDifficulty=recommended
 if(typeof preview?.practice==='boolean')result.practice=preview.practice
 if(result.missing||level||recommended||result.practice===true)return result
}
// Only the recipient's native trial status can explain a blocked trip.
// An entrance is a landmark. It is not an instruction to move to it.
function trialRoute(r){
 if(r.active!==false||r.participant!==false||r.canStart!==false||r.floor!==0||r.selfFloor!==0||
    !Number.isSafeInteger(r.travelMana)||r.travelMana<1||r.travelMana>10000)return
 const insufficient=r.reason==='travel_mana_required'&&r.requiresWorldAction===true&&r.nextCommand==='/mycli status'
 const t=r.entryTravel
 const available=r.reason==='reach_trial_entrance'&&r.nextCommand===TRAVEL&&
   t?.source==='qiandengji-travel-profile'&&t.verifyQuery==='trial.status'&&
   t.step?.skill==='server_travel'&&t.step.command===TRAVEL
 if(!insufficient&&!available)return
 const where=insufficient?[r.entrance?.x,r.entrance?.y,r.entrance?.z]:t.step.at
 const route={reason:r.reason,travelMana:r.travelMana}
 if(r.worldKey==='minecraft:overworld'&&(insufficient||t.step.dimension==='overworld')&&
    Array.isArray(where)&&where.length===3&&where.every(Number.isSafeInteger)&&Math.abs(where[0])<=30000000&&
    Math.abs(where[2])<=30000000&&where[1]>=-64&&where[1]<=319)
    route[insufficient?'entrance':'landing']=[...where]
 return route
}
export {state as verifiedPartyState}
function state(r,me){
 if(!obj(r)||r.available!==true||r.type!=='party'||r.queryOnly!==true||r.sessionOnly!==true||r.inviteStateKnown!==true||
  !uuid(r.selfUuid)||me&&r.selfUuid!==me.uuid||typeof r.inParty!=='boolean'||!Array.isArray(r.members)||r.memberCount!==r.members.length||
  r.members.length>5||r.members.some(x=>!uuid(x?.uuid)||!name(x.name)||typeof x.online!=='boolean')||
  new Set(r.members.map(x=>x.uuid)).size!==r.members.length)return false
 if(r.inParty)return uuid(r.partyId)&&uuid(r.leaderUuid)&&r.members.some(x=>x.uuid===r.selfUuid&&x.online)&&r.members.some(x=>x.uuid===r.leaderUuid)
 const i=r.pendingInvite
 return r.partyId==null&&r.members.length===0&&(i==null?r.phase==='not_in_party':
  r.phase==='invited'&&uuid(i.inviterUuid)&&i.inviterUuid!==r.selfUuid&&name(i.inviter)&&
  Number.isSafeInteger(i.expiresInSeconds)&&i.expiresInSeconds>0&&i.acceptCommand===ACCEPT)
}
// A model may have read the guild status itself after the native gather.
// Match the installed status parser and the real leader. No text or command
// from the receipt is used to choose an action.
export function verifiedGatherStatus(value,me,leader){
 const d=value?.data,p=d?.reply?.data
 const id=typeof me==='string'?me.toLowerCase().replace(/^([\da-f]{8})([\da-f]{4})([\da-f]{4})([\da-f]{4})([\da-f]{12})$/,'$1-$2-$3-$4-$5'):null
 return !!(uuid(id)&&!value?.failed&&!d?.busy&&!d?.reused&&!d?.partialReply&&d?.phase==='replied'&&
   d.outcomeUnknown===false&&d.command===PARTY&&Array.isArray(d.arguments)&&d.arguments.length===0&&
   typeof d.requestId==='string'&&/^query-[\w-]{1,100}$/.test(d.requestId)&&d.reply?.ok===true&&
   !d.reply.dataTruncated&&state(p,{uuid:id})&&p.inParty&&p.memberCount===2&&
   p.leaderUuid!==id&&p.members.some(x=>x.uuid===p.leaderUuid&&x.name===leader&&x.online)&&
   (p.leader===undefined||p.leader===leader))
}
function plan(r,args,me,username){
 if(!obj(r)||r.type!=='partyPlan'||r.queryOnly!==true||r.sessionOnly!==true||r.automaticActions!==false||
  !Array.isArray(r.requested)||r.requested.length!==2||r.requiredMembers!==2||typeof r.membershipConfirmed!=='boolean'||
  !Array.isArray(r.joined)||!Array.isArray(r.missing)||args.length!==2||args[1]!==username)return false
 const [p,m]=r.requested
 if(!r.requested.every((x,i)=>uuid(x?.uuid)&&x.name===args[i]&&name(x.name)&&typeof x.online==='boolean')||p.uuid===m.uuid||me&&m.uuid!==me.uuid)return false
 const ids=[...r.joined,...r.missing]
 return ids.length===2&&ids.includes(p.uuid)&&ids.includes(m.uuid)
}
function roster(r,me){
 return obj(r)&&r.schemaVersion===1&&r.success===true&&r.action==='status'&&typeof r.inParty==='boolean'&&uuid(r.selfUuid)&&
  (!me||me.uuid===r.selfUuid)&&Array.isArray(r.roster)&&r.roster.length<=5&&r.roster.every(x=>uuid(x?.uuid)&&typeof x.online==='boolean')&&
  new Set(r.roster.map(x=>x.uuid)).size===r.roster.length&&(!r.inParty||r.roster.some(x=>x.uuid===r.selfUuid&&x.online))
}
export function partyQueries(identity,port){
 const def=(id,description,form,accept,tag='MC_RPG')=>({
   // command() opens a correlated read. SDK command matching must not probe it.
   id,description,commandRoute:false,argumentsSchema:id==='party.plan'?{minItems:2,maxItems:2,items:{type:'string',pattern:'^[a-zA-Z0-9_]{3,16}$',maxLength:16}}:noArgs,
   command(args){
     if(!Array.isArray(args))return null
     const me=identity?.()
     if(identity&&(!me||!name(me.name)||!uuid(me.uuid)))return null
     const cmd=form(args,me)
     if(!cmd||port&&!port.beginRead(id,args,me))return null
     return cmd
   },
   matchReply(text,args,username){
     const me=identity?.()
     if(!name(username)||identity&&(!me||me.name!==username||!uuid(me.uuid)))return null
     const r=json(text,tag)
     if(!r||!form(args,me)||!accept(r,args,me,username))return null
     if(port&&!port.read(id,r,me,args,text))return null
     return {data:r,ok:true}
   }})
 return [
  def('party.status','本人原生队伍与限时邀请。空参数，只读。',a=>a.length===0?PARTY:null,(r,a,m)=>state(r,m)),
  def('party.plan','只读核对当前邀请。参数为 [邀请人账号,本人账号]，不建队、不发送邀请。',(a,m)=>a.length===2&&a.every(name)&&a[0].toLowerCase()!==a[1].toLowerCase()&&(!m||a[1]===m.name)?'/mycli guild party plan '+a.join(' ')+' --json':null,plan),
  def('party.roster','空参数查正式玩家名册。在线人数或同行伙伴不代表入场。',a=>a.length===0?ROSTER:null,(r,a,m)=>roster(r,m),'MC_PARTY_STATE')]
}
const fresh=(at,now,ttl)=>Number.isSafeInteger(at)&&now>=at&&now-at<ttl
const player=(me,id,account)=>me.online.some(x=>x.uuid===id&&x.name===account)
// A verified server event is only a short-lived reason to read. Its destination,
// dimension, text, commands and claimed timestamp are never persisted or used.
function gatherHint(row,me,now){
 if(row?.event!=='party_gather'||!['here','arena'].includes(row.goal)||!forSelf(row,me)||
    row.toUuid!==undefined&&row.toUuid!==me.uuid||row.toName!==undefined&&row.toName!==me.name||
    !uuid(row.leaderUuid)||row.leaderUuid===me.uuid||!name(row.leaderName)||
    !player(me,row.leaderUuid,row.leaderName))return
 return {uuid:row.leaderUuid,name:row.leaderName,at:now,...(row.goal==='arena'?{goal:'arena'}:{})}
}
const together=(row,me,peer)=>row?.inParty===true&&row.members.length===2&&row.members.every(x=>x.online&&player(me,x.uuid,x.name))&&
 row.members.some(x=>x.uuid===peer?.uuid&&x.name===peer.name)&&row.members.some(x=>x.uuid===me.uuid&&x.name===me.name)
// The optional destination always comes from an authenticated personal status.
export const isMeeting=c=>typeof c==='string'&&/^\/mycli locate tp [A-Za-z0-9_]{3,16}$/.test(c)
function meeting(s,me){
 const r=s.status,p=s.peer,world=r?.location?.world
 // Never substitute a locate/teleport to the leader for a trial invitation.
 if(s.gather?.goal==='arena'||!r||!p||!together(r,me,p)||s.mismatch||s.joinIntent&&!s.matched||r.phase!=='assembling'||r.pendingInvite||
    r.leaderUuid!==p.uuid||r.leader!==p.name||p.role!=='LEADER'||r.members.find(x=>x.uuid===me.uuid)?.role!=='MEMBER'||
    !uuid(world?.uuid)||world.key!==me.world||me.worldUuid&&world.uuid!==me.worldUuid||
    r.members.some(x=>x.sameWorld!==true||x.location?.world?.key!==me.world||x.location?.world?.uuid!==world.uuid)||
    !Number.isFinite(p.distance)||p.distance<=8||r.rendezvousCommand!=='/mycli locate tp '+p.name||
    r.nextCommand!==r.rendezvousCommand||r.rendezvousMana!==8||r.rendezvousCooldownSeconds!==20)return
 return r.rendezvousCommand
}
const digest=t=>createHash('sha256').update(JSON.stringify(t)).digest('hex')
// Correlate only the two authenticated parties. The volatile digest is not
// a permit and cannot authorize a command or group membership.
export function invitationPair(r) {
 if(state(r)&&!r.inParty&&r.phase==='invited')
   return digest([r.selfUuid,r.pendingInvite.inviterUuid,r.pendingInvite.inviter])
}
// A server-routed party line can reach a teammate outside this world. No
// position, dimension type or missing distance attests that separation. Match
// the two native reports and the sender's active world, including UUIDs.
function otherWorld(me,leader,report,members){
 const self=members?.find?.(v=>v?.uuid===me.uuid)
 const peer=members?.find?.(v=>v?.uuid===leader?.uuid)
 const from=report?.location?.world,to=peer?.location?.world
 if(!leader||!uuid(from?.uuid)||!Array.isArray(members)||members.length!==2||
    report?.phase!=='assembling'||report.leaderUuid!==leader.uuid||report.leader!==leader.name||
    self?.name!==me.name||self.online!==true||self.role!=='MEMBER'||self.sameWorld!==true||
    peer?.name!==leader.name||peer.online!==true||peer.role!=='LEADER'||
    peer.sameWorld!==false||peer.distanceUnavailableReason!=='different_world'||peer.distance!=null||
    from.key!==me.world||me.worldUuid!=null&&from.uuid!==me.worldUuid||self.location?.world?.key!==from.key||
    self.location.world.uuid!==from.uuid||!uuid(to?.uuid)||to.uuid===from.uuid||
    typeof to.key!=='string'||to.key===from.key||!/^[a-z0-9_.-]+:[a-z0-9_./-]+$/.test(to.key))return
 return digest([me.uuid,from.key,from.uuid,leader.uuid,to.key,to.uuid])
}
function replyRoute(s,me){
 const p=s.peer
 if(p?.sameWorld===true&&Number.isFinite(p.distance)&&p.distance>6&&p.distance<=60000000&&
   !p.distanceUnavailableReason)return 'remote'
 const other=otherWorld(me,p,s.status,s.status?.members)
 if(other&&other===s.rosterWorld)return other
}
function lastPartyReply(dir){
 const folder=join(dir,'party-attempts')
 if(!existsSync(folder))return
 let last
 try{
   for(const name of readdirSync(folder)){
     if(!/^[\da-f]{64}\.json$/.test(name))continue
     const entry=JSON.parse(readFileSync(join(folder,name),'utf8'))
     if(entry.channel==='party'){
       if(!Number.isSafeInteger(entry.at))return Infinity
       last=Math.max(last??0,entry.at)
     }
   }
   return last
 }catch{return Infinity}
}
export class PartySession{
 constructor(dir,clock=Date.now,replyPeers=[]){
   this.dir=dir;this.clock=clock
   this.replyPeers=new Set(Array.isArray(replyPeers)&&replyPeers.every(name)?replyPeers:[])
   if(dir&&this.replyPeers.size)this.lastReply=lastPartyReply(dir)
 }
 bind(me){
   if(!me?.scope||!me.owner||!uuid(me.uuid)||!name(me.name)||!me.world||me.world==='*'||!Array.isArray(me.online)){
     this.state=null;return
   }
   if(this.state?.scope!==me.scope)this.state={scope:me.scope,coop:new Cooperation()}
   return this.state
 }
 revokeMembership(me){
   const s=this.bind(me)
   if(!s)return
   s.gather=s.invite=s.offer=s.request=s.status=s.roster=s.trial=s.start=s.preparation=null
   s.gatherInvite=false
   s.coop=new Cooperation()
   if(s.matched){s.joinIntent=null;s.matched=false;s.mismatch=false}
 }
 beginRead(id,a,me){
   const s=this.bind(me),now=this.clock()
   if(!s)return false
   if(id==='party.plan'){
     if(!this.invited(s,me,now)||s.peer.name!==a[0]||a[1]!==me.name)return false
     s.offer=null
   }else if(id==='party.status'){
     s.checkedNoticeAt=s.hint
     if(s.joinIntent)s.joinIntent.checked=true
     s.offer=s.status=s.trial=null
     if(s.preparation?.source==='MC_TRIAL_ASSEMBLY')s.preparation=null
   }else if(id==='party.roster'){
     if(!this.joined(s,me,now))return false
     s.roster=s.trial=s.offer=null
     s.coop=new Cooperation()
   }else return false
   s.request={id,at:now,args:JSON.stringify(a)}
   return true
 }
 invited(s,me,now){
   return s.status?.phase==='invited'&&!s.status.inParty&&s.peer&&now<s.until&&fresh(s.at,now,20000)&&player(me,s.peer.uuid,s.peer.name)
 }
 joined(s,me,now){return fresh(s.at,now,60000)&&together(s.status,me,s.peer)}
 read(id,r,me,args,wire){
   const s=this.bind(me),now=this.clock(),q=s?.request
   if(!s||q?.id!==id||q.args!==JSON.stringify(args)||!fresh(q.at,now,12000))return false
   if(r.location?.world?.key&&r.location.world.key!==me.world||me.worldUuid&&r.location?.world?.uuid&&me.worldUuid!==r.location.world.uuid)return false
   if(id==='party.status'){
      s.status=r;s.at=q.at;s.roster=s.trial=s.offer=null;s.coop=new Cooperation()
      s.departure=null
      if(!r.inParty){
        s.start=s.preparation=null
        // Only a previously confirmed membership can be retired here.
        // Unknown accept outcomes keep their single-use attempt marker.
        if(s.matched){s.joinIntent=null;s.matched=false;s.mismatch=false}
      }
      const v=r.pendingInvite
      s.peer=!r.inParty&&v?{name:v.inviter,uuid:v.inviterUuid}:r.members.find(x=>x.uuid!==me.uuid)
      const g=s.gather
      // A new invite may be followed immediately by an arena notice before
      // membership is settled. Only the fresh personal status can select the
      // invitation branch. This association never proves party membership.
      s.gatherInvite=!!(g?.goal==='arena'&&fresh(g.at,now,60000)&&q.at>=g.at&&
        !r.inParty&&r.phase==='invited'&&v?.inviterUuid===g.uuid&&v.inviter===g.name&&
        player(me,g.uuid,g.name))
      if(g&&(g.party&&g.party!==r.partyId||!fresh(g.at,now,60000)||q.at<g.at||!together(r,me,s.peer)||r.leaderUuid!==g.uuid||
        s.peer.uuid!==g.uuid||s.peer.name!==g.name||r.leader!==undefined&&r.leader!==g.name))s.gather=null
      if(s.gather&&r.inParty)s.gather.party=r.partyId
      s.until=v?q.at+Math.max(0,v.expiresInSeconds-1)*1000:0
      if(s.joinIntent&&r.inParty&&(r.partyId!==s.joinIntent.party||s.peer?.uuid!==s.joinIntent.peer))s.mismatch=true
      if(s.joinIntent&&r.inParty&&r.partyId===s.joinIntent.party&&s.peer?.uuid===s.joinIntent.peer)s.matched=true
      const command=meeting(s,me)
      if(command)s.offer={command,party:r.partyId,token:randomUUID(),at:q.at}
   }else if(id==='party.plan'){
      if(!this.invited(s,me,now)||r.requested[0].uuid!==s.peer.uuid)return false
      if(r.requested.every(x=>x.online===true)&&r.phase==='invited'&&r.nextAction==='accept'&&r.nextCommand===ACCEPT&&r.membershipConfirmed===false&&
        uuid(r.nativePartyId)&&r.leaderUuid===s.peer.uuid&&r.nativeMemberCount===1&&r.joined.length===1&&r.joined[0]===s.peer.uuid&&
        r.missing.length===1&&r.missing[0]===me.uuid)
        s.offer={command:ACCEPT,token:randomUUID(),party:r.nativePartyId,at:q.at}
   }else if(id==='party.roster'){
      if(!this.joined(s,me,now)||r.partyId!==s.status.partyId||!r.inParty||r.roster.length!==2||
        !r.roster.every(x=>x.online&&s.status.members.some(y=>y.uuid===x.uuid)))return false
      s.coop.observe(wire,me,now)
      if(s.coop.players(me.scope,now,me.online.map(x=>x.uuid))!==2)return false
      s.roster=q.at
     s.rosterWorld=Array.isArray(r.memberDetails)
       ?otherWorld(me,s.peer,r,r.memberDetails):undefined
      // A voluntary roster check invalidates the previous choice. Keep a new,
      // unverified option only within the original status lifetime.
      const command=meeting(s,me)
      if(!this.refreshing&&command&&fresh(s.at,now,45000)&&s.coop.players(me.scope,now,me.online.map(x=>x.uuid))===2)
        s.offer={command,party:r.partyId,token:randomUUID(),at:s.at}
   }else return false
   s.request=null
   return true
 }
 // The engine calls this only from its verified native server feedback hook.
 notice(wire,me){
   const s=this.bind(me),now=this.clock()
   if(!s)return
   if(/^(?:\[组队邀请\] |MC_PARTY_EVENT |\[队伍 )/u.test(wire)){
     const event=json(wire,'MC_PARTY_EVENT')
     if(event?.schemaVersion===1&&event.event==='party_ready_changed'){
       // A readiness notification is neither a roster change nor proof of our
       // own readiness. It cannot replace a gather or extend its lifetime.
       if(s.trial?.phase==='platform')s.trial=null
       return
     }
     const next=gatherHint(event,me,now)
     // An identical arena notice can follow the personal status while its
     // correlated roster is still pending. Keep the first timestamp only.
     // Never coalesce across a membership change, an offline leader or a
     // different target. A removal (including an unfamiliar event) wins.
     if(next?.goal==='arena' && s.gather?.goal==='arena' && s.gather.wire===digest(wire) &&
        fresh(s.gather.at,now,45000) && s.gather.uuid===next.uuid && s.gather.name===next.name &&
        (!s.status || this.joined(s,me,now)&&s.status.leaderUuid===next.uuid&&s.gather.party===s.status.partyId))return
     s.gatherInvite=false
     s.gather=next
     if(s.gather){s.gather.wire=digest(wire);if(this.replyPeers.has(s.gather.name))s.gather.replyToken=randomUUID()}
     if(s.gather&&s.status?.inParty&&fresh(s.at,now,60000)&&s.status.leaderUuid===s.gather.uuid)
       s.gather.party=s.status.partyId
     s.invite=event?.event==='party_invite'&&forSelf(event,me)&&
       event.toUuid===me.uuid&&event.toName===me.name&&uuid(event.fromUuid)&&event.fromUuid!==me.uuid&&
       name(event.fromName)&&player(me,event.fromUuid,event.fromName)
       ? {uuid:event.fromUuid,name:event.fromName}:null
     s.request=s.offer=s.status=s.roster=s.trial=s.start=s.preparation=null;s.hint=now
     return
   }
   if(!/^(?:MC_TRIAL_(?:STATE|ASSEMBLY|RESULT|RETURN)|MC_DUNGEON_START) /.test(wire))return
   s.preparation=null
   const online=me.online.map(x=>x.uuid)
   const verified=this.joined(s,me,now)&&!s.mismatch&&(!s.joinIntent||s.matched)&&
      fresh(s.roster,now,60000)&&s.coop.players(me.scope,now,online)===2
   if(!verified&&!wire.startsWith('MC_TRIAL_STATE '))return
   if(wire.startsWith('MC_DUNGEON_START ')){
     s.start=s.trial=s.offer=null
     const pairs=wire.slice(17).split(' ')
     if(pairs.some(x=>!/^[A-Za-z][\w]*=[A-Za-z0-9_-]+$/.test(x)))return
     const f=Object.fromEntries(pairs.map(x=>x.split('=')))
     if(Object.keys(f).length!==pairs.length||f.recipient!==me.name||f.starter!==s.peer.name||f.partySize!=='2'||
       f.floor!=='1'||!uuid(f.run)||!/^\d+$/.test(f.revision)||!Number.isSafeInteger(+f.revision))return
     s.start={run:f.run,revision:+f.revision,at:now,peer:s.peer.uuid,party:s.status.partyId};return
   }
   if(/^MC_TRIAL_(RESULT|RETURN) /.test(wire)){s.start=s.trial=s.offer=null;return}
   if(wire.startsWith('MC_TRIAL_ASSEMBLY ')){
     s.trial=s.offer=null
     const a=json(wire,'MC_TRIAL_ASSEMBLY')
     const member=selfAtAssembly(a,'confirmation_required',s,me,now)
     if(!member)return
     s.coop.observe(wire,me,now)
     s.preparation=preparation('MC_TRIAL_ASSEMBLY',a,now,s.coop.preview(me.scope,now),member)
     if(s.coop.assembled(me.scope,now,online))
       s.trial={at:now,phase:'platform',expiresAt:a.expiresAt}
     return
   }
   if(wire.startsWith('MC_TRIAL_STATE ')){
     if(verified)s.trial=s.offer=null
     if(wire.length>65536||/[\r\n]/.test(wire))return
     const reply=trialStatus?.matchReply(wire,[],me.name)
     const r=reply?.ok&&reply.data
     if(!forSelf(r,me)||r.worldKey!==me.world)return
     const member=verified?selfAtAssembly(r.assembly,'preview',s,me,now):undefined
     if(verified&&(!r.assembly||member))s.coop.observe(wire,me,now)
     if(r.active===false&&r.participant===false)
       s.preparation=preparation('MC_TRIAL_STATE',r,now,member?s.coop.preview(me.scope,now):undefined,member)
     if(!verified)return
     if(r.participant===true&&r.active===true&&Number.isSafeInteger(r.floor)&&r.floor>=1&&uuid(r.run)){
       const start=s.start
       const same=!!start&&fresh(start.at,now,60000)&&start.run===r.run&&start.peer===s.peer.uuid&&
         start.party===s.status.partyId&&r.lifecycle==='active'&&r.floor===1&&r.selfFloor===1&&r.presentPlayers===2&&
         Number.isSafeInteger(r.revision)&&r.revision>=start.revision
       s.trial={at:now,phase:same?'same-run':'participating',floor:r.floor,run:r.run};return
     }
     if(r.active!==false||r.participant!==false)return
     const route=trialRoute(r)
     if(route?.reason==='travel_mana_required'){
       s.trial={at:now,phase:'travel-mana',route};return
     }
     if(r.reason==='reach_trial_entrance'&&r.nextCommand===TRAVEL&&r.canStart===false&&r.floor===0&&r.selfFloor===0&&
        r.entryTravel?.source==='qiandengji-travel-profile'&&r.entryTravel.step?.command===TRAVEL){
       s.trial={at:now,phase:'approach',route,worldKey:r.worldKey};s.offer={at:now,command:TRAVEL,token:randomUUID(),party:s.status.partyId}
     }else if(r.reason==='enter_gathering_platform'){
       if(r.requiresWorldAction===true&&r.floor===0&&r.selfFloor===0&&
        r.walkTarget?.world===r.world&&typeof r.world==='string'&&r.world!=='unknown'&&
        [r.walkTarget.x,r.walkTarget.y,r.walkTarget.z].every(Number.isSafeInteger))
         s.trial={at:now,phase:'bridge',point:[r.walkTarget.x,r.walkTarget.y,r.walkTarget.z]}
     }else if(member&&s.coop.assembled(me.scope,now,online))s.trial={at:now,phase:'platform',expiresAt:r.assembly.expiresAt}
   }
 }
 marker(me,s,o){return join(this.dir,'party-attempts',digest([me.owner,s.peer.uuid,o.party,o.command])+'.json')}
 view(me){
   const s=this.bind(me),now=this.clock()
   if(!s)return
   const from=s.peer?.name,peer=s.peer?.uuid
   const valid=this.invited(s,me,now)
   const joined=this.joined(s,me,now)&&!s.mismatch&&(!s.joinIntent||s.matched)
   const roster=joined&&fresh(s.roster,now,60000)&&s.coop.players(me.scope,now,me.online.map(x=>x.uuid))===2
   const trial=roster&&fresh(s.trial?.at,now,15000)&&(s.trial.expiresAt===undefined||now<s.trial.expiresAt)?s.trial:null
   const o=s.offer
   const base={peer:from,scope:s.scope,at:now,noticeAt:s.hint}
   // An invitation is a decision, never partnership. Only this body's own
   // fresh roster and current online set can attest a teammate.
   if(roster&&peer&&player(me,peer,from)){
     base.partnerReady=true
     if(s.peer.sameWorld===true&&typeof s.peer.distance==='number'&&Number.isFinite(s.peer.distance)&&
       s.peer.distance>=0&&s.peer.distance<=60000000&&fresh(s.at,now,15000))base.distance=s.peer.distance
     if(s.rosterWorld&&s.peer.sameWorld===false&&replyRoute(s,me))base.separateWorlds=true
     if(trial?.route)base.travel=structuredClone(trial.route)
   }
   const g=s.gather
   if(g&&(!fresh(g.at,now,60000)||!player(me,g.uuid,g.name)))s.gather=null
   if(s.gather&&!s.mismatch){
     const confirmed=!!(roster&&s.at>=g.at&&s.roster>=s.at&&s.status.leaderUuid===g.uuid&&peer===g.uuid&&from===g.name)
     base.gather={leaderName:g.name,at:g.at,confirmed,...(g.goal==='arena'?{goal:'arena'}:{})}
     // Only finish() consumes this notice's reply. It proves no delivery or travel.
     if(confirmed&&g.replyToken===null)base.replyAttempted=true
   }
   if(!this.pending&&!this.refreshing&&base.gather?.confirmed&&!this.replyCooling(now)&&this.replyReady(s,me,now))
     base.replyPermit=g.replyToken
   if(!valid&&!s.mismatch&&fresh(s.preparation?.at,now,15000))base.preparation=structuredClone(s.preparation)
   // A command submission is not membership. Still allow a fresh,
   // authenticated gather from that same leader to request the missing
   // personal read. Never let the pending join activate another command.
   if(s.mismatch)return {...base,phase:'check-only'}
   // The preflight roster proves membership, not a distance after travel.
   // Only a new personal read can refresh its geometry, even after a timeout.
   if(roster&&s.departure&&!trial)return {...base,phase:'check-only',afterTravel:true,
     ...(s.departure.submitted && fresh(s.departure.at,now,2500)?{submittedAt:s.departure.at}:{})}
   if(s.joinIntent&&!s.matched){
     if(!this.pending&&!s.status&&base.gather&&g.uuid===s.joinIntent.peer&&
        fresh(s.hint,now,60000)&&s.checkedNoticeAt!==s.hint)
       return {...base,phase:'status',verifyNotice:'gather'}
     const sent=s.joinIntent.sentAt
     if(!this.pending&&!s.joinIntent.checked&&fresh(sent,now,60000)&&now-sent>=500)
       return {...base,phase:'check-only',noticeAt:sent,verifyNotice:'receipt'}
     return {...base,phase:'check-only'}
   }
   if(o&&fresh(o.at,now,12000)&&(o.command===ACCEPT&&valid||o.command===TRAVEL&&trial?.phase==='approach')){
     if(!this.dir||existsSync(this.marker(me,s,o)))return {...base,phase:'check-only'}
     return {...base,phase:o.command===ACCEPT?'decide':'approach',command:o.command,permit:o.token}
   }
   if(o?.command===ACCEPT&&this.dir&&fresh(o.at,now,45000)&&now<s.until&&s.peer&&
      player(me,s.peer.uuid,s.peer.name)&&!s.joinIntent&&!s.mismatch&&!existsSync(this.marker(me,s,o)))
     return {...base,phase:'recheck',command:ACCEPT,permit:o.token}
   if(joined&&(!base.gather||base.gather.confirmed)&&this.dir&&isMeeting(o?.command)&&fresh(o.at,now,45000)&&o.command===meeting(s,me)&&
      !existsSync(this.marker(me,s,o)))
     return {...base,phase:'meet-team',command:o.command,permit:o.token,
        ...(fresh(s.at,now,15000)?{distance:s.peer.distance}:{})}
   // Keep an invitation to *recheck* visible to a slow local model. The
   // old trial projection never authorizes travel. Only a still-current
   // gather from this leader can carry the decision to a new three-read check.
   if(o?.command===TRAVEL&&this.dir&&!o.verified&&roster&&s.trial?.phase==='approach'&&
      s.trial.at===o.at&&fresh(o.at,now,45000)&&base.gather?.confirmed&&g.goal==='arena'&&
      !existsSync(this.marker(me,s,o))){
     // A slow turn can outlive the 15s live report. Retain only the pack's
     // static public landmark, never the old roster distance or admission.
     const t=s.trial
     if(!trial&&t.worldKey===me.world&&t.route?.landing)
       base.lastLanding={observedAt:t.at,worldKey:t.worldKey,point:[...t.route.landing]}
     return {...base,phase:'approach',refreshRequired:true,command:TRAVEL,permit:o.token}
   }
   if(valid)return {...base,phase:'plan',pair:invitationPair(s.status),names:[from,me.name],...(s.gatherInvite?{invitedToArena:true}:{})}
   if(joined&&!roster)return {...base,phase:'roster'}
   if(roster)return {...base,phase:trial?.phase==='approach'?'status':trial?.phase??'trial',floor:trial?.floor,run:trial?.run,point:trial?.point}
   if(base.preparation)return {...base,phase:'status'}
   if(fresh(s.hint,now,60000)&&!s.status){
     const reason=base.gather?'gather':s.invite&&player(me,s.invite.uuid,s.invite.name)?'invite':null
     return {phase:'status',scope:s.scope,at:now,noticeAt:s.hint,
       ...(reason&&s.checkedNoticeAt!==s.hint?{verifyNotice:reason}:{}),
       ...(base.gather?{gather:base.gather}:{})}
   }
 }
 // Accept only the server's addressed gather and our own correlated status.
 // The old recipient or an event's embedded command can never direct a reply.
 replyReady(s,me,now){
   const g=s?.gather,r=s?.status,p=s?.peer
   return !!(this.dir&&me&&s.scope===me.scope&&g?.goal==='arena'&&g.replyToken&&
     this.replyPeers.has(g.name)&&fresh(g.at,now,60000)&&s.hint===g.at&&
     !s.request&&!s.mismatch&&(!s.joinIntent||s.matched)&&this.joined(s,me,now)&&
     fresh(s.roster,now,60000)&&s.roster>=s.at&&s.at>=g.at&&
     r.partyId===g.party&&r.leaderUuid===g.uuid&&r.leader===g.name&&
     !r.pendingInvite&&p.uuid===g.uuid&&p.name===g.name&&replyRoute(s,me)&&
     s.coop.players(me.scope,now,me.online.map(x=>x.uuid))===2)
 }
 async reserveReply(args,current,read){
   const me=current(),s=this.bind(me),g=s?.gather,now=this.clock()
   if(!replyArgs(args)||this.pending||this.refreshing||!this.replyReady(s,me,now)||
      g.replyToken!==args.partyPermit||this.replyCooling(now))return false
   const party=s.status.partyId,token=args.partyPermit,route=replyRoute(s,me)
   const same=()=>{const live=current(),t=this.clock()
     return !!(live&&live.scope===me.scope&&this.state===s&&s.gather===g&&g.party===party&&g.replyToken===token&&
       fresh(now,t,12000)&&fresh(g.at,t,60000)&&player(live,g.uuid,g.name)&&!s.mismatch)
   }
   this.refreshing=true
   try{
     for(const id of ['party.status','party.roster']){
       if(!same())return false
       const result=await read({query:id}),d=result?.data,t=this.clock()
       if(result?.failed||d?.query!==id||d.reused||d.busy||d.phase!=='replied'||!d.requestId||
          typeof d.requestId!=='string'||d.outcomeUnknown!==false||d.reply?.ok!==true||!same()||
          s.status?.partyId!==party||s.at<now||!fresh(s.at,t,12000)||s.request||
          id==='party.roster'&&(!fresh(s.roster,t,12000)||s.roster<now))return false
     }
     const live=current(),t=this.clock()
     if(!same()||!this.replyReady(s,live,t)||route!==replyRoute(s,live)||this.replyCooling(t))return false
     const text=args.partyText,command=PARTY_CHAT+' '+text
     const key=digest([me.owner,party,g.uuid,'party-reply',text.normalize('NFKC').replace(/[\s\p{P}]/gu,'').toLowerCase()])
     // Write before the call. Preserve an unknown result even after reconnect.
     const path=join(this.dir,'party-attempts')
     mkdirSync(path,{recursive:true})
     writeFileSync(join(path,key+'.json'),JSON.stringify({requestId:token,at:t,channel:'party',delivery:'unknown'})+'\n',
       {flag:'wx',mode:0o600,flush:true})
     this.lastReply=t
     this.pending={token,command,scope:s.scope,reply:true,route,peer:g.uuid,party,gather:g,state:s,at:now}
     return true
   }catch{return false}
   finally{this.refreshing=false}
 }
 replyCooling(now){return this.lastReply!==undefined&&now-this.lastReply<180000}
 async confirmMeeting(token,current,query){
   const me=current(),v=this.view(me),s=this.state
   if(!s||v?.phase!=='meet-team'||v.permit!==token||this.pending||this.refreshing)return false
   const prior={at:s.offer.at,party:s.status.partyId,peer:s.peer.uuid,world:s.status.location.world.uuid,hint:s.hint}
   this.refreshing=true
   s.offer=null
   try{
     for(const id of ['party.status','party.roster']){
       if(current()?.scope!==me.scope||this.state!==s||s.hint!==prior.hint)return false
       const reply=await query({query:id}),d=reply?.data,now=this.clock(),live=current()
       if(reply?.failed||d?.query!==id||d.reused||d.busy||d.phase!=='replied'||d.outcomeUnknown!==false||!d.reply?.ok||
          !d.requestId||live?.scope!==me.scope||this.state!==s||s.hint!==prior.hint||!fresh(prior.at,now,45000)||
          s.status?.partyId!==prior.party||s.peer?.uuid!==prior.peer||s.status?.location?.world?.uuid!==prior.world||
          meeting(s,live)!==v.command||!fresh(s.at,now,12000))return false
     }
     const live=current(),now=this.clock()
     if(live?.scope!==me.scope||!fresh(s.roster,now,12000)||s.coop.players(me.scope,now,live.online.map(x=>x.uuid))!==2)return false
     s.offer={command:v.command,party:prior.party,token,at:s.at,verified:true}
     return true
   }catch{return false}
   finally{this.refreshing=false}
 }
 // The server may silently remove a member. An unsolicited gather contains
 // no party ID. Just before spending the model's choice, bind fresh *reads*
 // to the original party, leader, online roster and personal trial evidence.
 async confirmApproach(token,current,query){
   const me=current(),v=this.view(me),s=this.state
   if(!s||v?.phase!=='approach'||v.permit!==token||this.pending||this.refreshing)return false
   const prev={party:s.status.partyId,leader:s.status.leaderUuid,peer:s.peer.uuid,
     notice:s.hint,offerAt:s.offer.at,gather:s.gather?.at,started:this.clock(),
     timeForDecision:v.refreshRequired||v.gather?.goal==='arena'&&v.gather.confirmed?45000:12000}
   const same=()=>{
     const live=current(),now=this.clock()
     return live?.scope===me.scope&&this.state===s&&s.hint===prev.notice&&
       fresh(prev.offerAt,now,prev.timeForDecision)&&fresh(prev.started,now,12000)&&s.gather?.at===prev.gather&&
       s.status?.partyId===prev.party&&s.status.leaderUuid===prev.leader&&
       !s.mismatch&&s.peer?.uuid===prev.peer&&this.joined(s,live,now)&&
       (!s.gather||s.gather.goal==='arena'&&fresh(s.gather.at,now,60000)&&
         s.gather.uuid===prev.leader&&s.gather.uuid===prev.peer)
   }
   if(!same())return false
   this.refreshing=true
   let verified=false
   s.offer=null
   try{
     for(const id of ['party.status','party.roster','trial.status']){
       if(!same())return false
       const reply=await query({query:id}),d=reply?.data
       if(reply?.failed||d?.query!==id||d.reused||d.busy||d.phase!=='replied'||
          d.outcomeUnknown!==false||d.reply?.ok!==true||typeof d.requestId!=='string'||
          !d.requestId||!same()||!fresh(s.at,this.clock(),12000))return false
       if(id!=='party.status'&&!fresh(s.roster,this.clock(),12000))return false
     }
     const live=current(),now=this.clock()
     if(!same()||s.trial?.phase!=='approach'||s.offer?.command!==TRAVEL||
        s.offer.party!==prev.party||!fresh(s.trial.at,now,12000)||
        s.coop.players(me.scope,now,live.online.map(x=>x.uuid))!==2)return false
     // Use the oldest revalidated receipt as the dispatch deadline. Retain
     // the model's original ID, not the transient token created by the read.
     s.offer={...s.offer,token,at:Math.min(s.at,s.roster,s.trial.at,prev.started),verified:true}
     verified=true
     return true
   }catch{return false}
   finally{
     this.refreshing=false
     if(!verified&&s.offer?.command===TRAVEL)s.offer=null
   }
 }
 async refreshDecision(token,current,query){
   const me=current(),v=this.view(me),s=this.state
   if(!s||v?.phase!=='recheck'||v.permit!==token||this.pending||this.refreshing)return false
   const old={scope:s.scope,peer:s.peer.uuid,names:[s.peer.name,me.name],party:s.offer.party,
     expires:s.until,notice:s.hint,at:s.offer.at}
   this.refreshing=true
   s.offer=null
   try{
     for(const input of [{query:'party.status'},{query:'party.plan',arguments:old.names}]){
       if(current()?.scope!==old.scope||this.state!==s||s.hint!==old.notice)return false
       const reply=await query(input),d=reply?.data
       if(reply?.failed||d?.query!==input.query||d.reused||d.busy||d.phase!=='replied'||d.outcomeUnknown!==false||
          !d.reply?.ok||!d.requestId||current()?.scope!==old.scope||this.state!==s||s.hint!==old.notice||
          s.peer?.uuid!==old.peer||s.peer.name!==old.names[0]||Math.abs(s.until-old.expires)>2000||
          this.clock()>=old.expires||!fresh(old.at,this.clock(),45000))return false
     }
     if(s.offer?.party!==old.party||s.offer.command!==ACCEPT||!this.invited(s,current(),this.clock())||
        !fresh(s.offer.at,this.clock(),12000))return false
     // Preserve the original decision ID, but only after fresh status and plan agree.
     s.offer.token=token
     return true
   }catch{return false}
   finally{this.refreshing=false}
 }
 reserve(me,command,token,idle){
   const v=this.view(me),s=this.state
   if(!idle||this.refreshing||v?.phase==='recheck'||!v?.permit||v.permit!==token||v.command!==command||!this.dir||this.pending)return false
   if((isMeeting(command)||command===TRAVEL)&&(!s.offer.verified||!fresh(s.offer.at,this.clock(),12000)))return false
   const marker=this.marker(me,s,s.offer)
   try{
    mkdirSync(join(this.dir,'party-attempts'),{recursive:true})
    writeFileSync(marker,JSON.stringify({requestId:token,at:this.clock(),command,delivery:'unknown'})+'\n',{flag:'wx',mode:0o600,flush:true})
   }catch{return false}
   this.pending={token,command,scope:s.scope,peer:s.peer.uuid,offer:s.offer,state:s}
   if(command===ACCEPT)s.joinIntent={peer:s.peer.uuid,party:s.offer.party}
   return true
 }
 maySend(me,command,idle){
   const s=this.bind(me),p=this.pending,now=this.clock()
   if(p?.reply)return !!(idle&&s&&me&&p.state===s&&s.gather===p.gather&&p.scope===s.scope&&
      p.token===s.gather.replyToken&&p.command===command&&p.party===s.status?.partyId&&
      fresh(p.at,now,12000)&&fresh(s.at,now,12000)&&fresh(s.roster,now,12000)&&this.replyReady(s,me,now)&&p.route===replyRoute(s,me))
   if(!idle||!s||!p||p.scope!==s.scope||p.state!==s||p.command!==command||p.offer!==s.offer||
     !fresh(p.offer.at,now,12000)||p.peer!==s.peer?.uuid)return false
   if(isMeeting(command))return !!p.offer.verified&&fresh(s.roster,now,12000)&&s.status?.partyId===p.offer.party&&
       command===meeting(s,me)&&s.coop.players(me.scope,now,me.online.map(x=>x.uuid))===2
   if(command===ACCEPT)return !!this.invited(s,me,now)
   return command===TRAVEL&&!!p.offer.verified&&!!this.joined(s,me,now)&&s.status.partyId===p.offer.party&&
     fresh(s.at,now,12000)&&fresh(s.roster,now,12000)&&s.trial?.phase==='approach'&&fresh(s.trial.at,now,12000)&&
     (!s.gather||s.gather.goal==='arena'&&fresh(s.gather.at,now,60000)&&s.gather.uuid===s.status.leaderUuid)&&
     s.coop.players(me.scope,now,me.online.map(x=>x.uuid))===2
 }
 finish(result){
   const p=this.pending
   if(!p)return
   if(p.reply){
     p.gather.replyToken=null
     this.pending=null
     return
   }
   if(p.command===ACCEPT&&p.state.joinIntent&&!result?.failed&&!result?.data?.outcomeUnknown&&
      result?.data?.status==='client_submitted')p.state.joinIntent.sentAt=this.clock()
   if((isMeeting(p.command)||p.command===TRAVEL)&&p.state.offer===p.offer){
     const s=p.state
     // Keep the original receipt intact. A late preflight location must not
     // enable a remote reply, another trip, or a false claim of co-presence.
     s.peer={...s.peer,distance:undefined,sameWorld:undefined}
     s.rosterWorld=s.trial=s.request=null
     s.departure={at:this.clock(),submitted:!result?.failed&&!result?.data?.outcomeUnknown&&
       result?.data?.status==='client_submitted'}
   }
   p.state.offer=null
   this.pending=null
 }
}
