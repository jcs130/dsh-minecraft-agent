import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,readdirSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {MYMC_DEFAULTS,MymcAgentRuntime} from 'agent-mc-qiandengji'
import {nullLogger} from 'agent-mc-world/client'
import {createMinecraftMcpServer} from 'agent-mc-world/mcp'
import {Client} from '@modelcontextprotocol/sdk/client/index.js'
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js'
import {ServerQueryLane} from 'agent-mc-world/extension'
import {PartySession,ACCEPT,TRAVEL,partyQueries} from '../src/qiandengji/party.mjs'
import {createPartyWorld} from '../src/qiandengji/party-world.mjs'
import {PartyEngine,actionSupport,selectors} from '../src/qiandengji/party-engine.mjs'
const user={name:'TesterOne',uuid:'11111111-0000-4000-8000-000000000001'},mate={name:'GuestSun',uuid:user.uuid.replace(/1$/,'2')},team=user.uuid.replace(/1$/,'3'),world='minecraft:overworld'
const state={available:true,type:'party',queryOnly:true,sessionOnly:true,inParty:false,inviteStateKnown:true,selfUuid:user.uuid,
  members:[],memberCount:0,phase:'invited',location:{world:{key:world}},pendingInvite:{inviter:mate.name,inviterUuid:mate.uuid,expiresInSeconds:60,acceptCommand:ACCEPT}}
const joined={...state,phase:'assembled',pendingInvite:null,inParty:true,leaderUuid:mate.uuid,partyId:team,memberCount:2,members:[user,mate].map(x=>({...x,online:true}))}
const roster={schemaVersion:1,action:'status',success:true,selfUuid:user.uuid,inParty:true,partyId:team,roster:joined.members}
const plan={type:'partyPlan',queryOnly:true,sessionOnly:true,membershipConfirmed:false,automaticActions:false,requiredMembers:2,nativePartyId:team,
  nativeMemberCount:1,leaderUuid:mate.uuid,joined:[mate.uuid],missing:[user.uuid],requested:[...joined.members].reverse(),phase:'invited',nextAction:'accept',nextCommand:ACCEPT}
const preview={floor:0,selfFloor:0,maxFloor:8,remainingMobs:0,activityType:'trial_tower',active:false,participant:false,schemaVersion:1,worldKey:world,recipient:user.name,
  assembly:{schemaVersion:1,groupRule:'party_on_platform',phase:'preview',runStarted:false,admissibleOnConfirmationCount:2,
  members:[user,mate].map(x=>({uuid:x.uuid,canEnterOnConfirmation:true}))}}
const createDir=()=>mkdtempSync(join(tmpdir(),'dsh-q-party-'))
function fixture(dir=createDir()){
 let now=1800000000000
 const me={...user,world,scope:'self/session/1',owner:'offline',online:[user,mate]}
 const port=new PartySession(dir,()=>now)
 const defs=partyQueries(()=>me,port)
 const reads=[]
 function read(id,data,args=[],suffix=''){
  const lane=new ServerQueryLane({now:()=>now})
  try{
   const c={username:user.name,generation:'g',afterSequence:8,send:x=>reads.push(x)}
   const result=lane.call({query:id,arguments:args},defs,c)
   if(result.failed)return false
   return lane.receive((id==='party.roster'?'MC_PARTY_STATE ':'MC_RPG ')+JSON.stringify(data)+suffix,'g',user.name,9)
  }finally{lane.reset('fixture')}
 }
 const f={dir,me,port,reads,add:t=>now+=t,view:()=>port.view(me),notice:x=>port.notice(x,me),read,
  status:(d={})=>read('party.status',{...state,...d}),plan:(d={})=>read('party.plan',{...plan,...d},[mate.name,user.name]),
  pair:()=>{assert(read('party.status',joined));assert(read('party.roster',roster))},
  trial:(d={})=>port.notice('MC_TRIAL_STATE '+JSON.stringify({...preview,...d}),me),
  ready:()=>{assert(f.status());assert(f.plan());assert.equal(f.view().phase,'decide');return f.view().permit},
  reserve:(p,cmd=ACCEPT)=>port.reserve(me,cmd,p,true)}
 return f
}
import {mymcEngineConfig} from 'agent-mc-qiandengji'
function mock(f){
 const sent=[]
 const engine=new PartyEngine({cfg:mymcEngineConfig({...structuredClone(MYMC_DEFAULTS),host:'fixture.invalid',username:user.name,enabled:false,
    serverSafety:{privateMessages:false,commands:{mode:'allowlist',allow:['mycli']}}}),dataDir:f.dir,timezone:'Asia/Shanghai',botName:'Fixture'})
 const bot={username:user.name,inventory:{},game:{dimension:'overworld'},_client:{state:'play'},chat:x=>sent.push(x)}
 engine.connectionReadiness=()=>({ready:true})
 engine.bridge={bot,connectionState:{ready:true}}
 engine.team=f.port;engine.identity=()=>f.me;engine.idle=()=>true
 engine.resetObserveCounters=()=>{};engine.restrictedWorld=()=>false
 const cmd=engine.tools().find(t=>t.name==='mc_command')
 return {engine,bot,sent,command:args=>cmd.handler({action:'run',...args},{signal:new AbortController().signal})}
}
const gather=(delta={})=>'MC_PARTY_EVENT '+JSON.stringify({schemaVersion:1,event:'party_gather',goal:'here',
  leaderUuid:mate.uuid,leaderName:mate.name,world:'world',dimension:world,x:120,y:90,z:110,
  joinCommand:'/mycli locate tp '+mate.name+' --json',readyCommand:'/mycli social party ready on --json',...delta})

const away={assembly:undefined,reason:'reach_trial_entrance',canStart:false,nextCommand:TRAVEL}
const solo={...state,pendingInvite:null,phase:'not_in_party'}
function invitedToTravel(f){
  f.notice(gather({goal:'arena',joinCommand:'/mycli goto arena'}))
  assert.equal(f.view().verifyNotice,'gather')
  assert(!f.view().permit)
  f.pair()
  assert(f.view().gather.confirmed)
  f.trial(away)
  assert.equal(f.view().command,TRAVEL)
  return f.view().permit
}
function checkTravel(f,change,calls){
  return async ({query})=>{
    calls.push(query)
    const r=structuredClone(query==='party.status'?joined:query==='party.roster'?roster:away)
    const data={query,phase:'replied',requestId:'query-'+query,outcomeUnknown:false,reply:{ok:true}}
    change?.(query,r,data)
    if(query==='trial.status')f.trial(r)
    else data.reply.ok=f.read(query,r)
    return {data}
  }
}
test('an earlier arena gather cannot promote a silent removal, a new party or a delayed response to a travel grant',async()=>{
 for(const change of [
  (q,r)=>{if(q==='party.status')Object.assign(r,solo,{partyId:null,leaderUuid:null})},
  (q,r)=>{if(q==='party.status')r.partyId=user.uuid},
  (q,r)=>{if(q==='party.status')r.leaderUuid=user.uuid},
  (q,r)=>{if(q==='party.roster')r.roster[1].online=false},
  (q,r)=>{if(q==='trial.status')r.recipient=mate.name},
  (q,r,d)=>{if(q==='trial.status')d.outcomeUnknown=true},
  (q,r,d)=>{if(q==='party.roster')d.reused=true},
  (q,r,d,f)=>{if(q==='trial.status')f.add(13000)},
  (q,r,d,f)=>{if(q==='party.roster')f.notice('MC_PARTY_EVENT {"schemaVersion":1,"event":"party_removed"}')},
  (q,r,d,f)=>{if(q==='party.status')f.me.scope='another-connection'},
  (q,r,d,f)=>{if(q==='trial.status')f.me.online=[user]},
 ]){
   const f=fixture(),permit=invitedToTravel(f),calls=[]
   assert(!f.reserve(permit,TRAVEL))
   assert.equal(await f.port.confirmApproach(permit,()=>f.me,checkTravel(f,(...a)=>change(...a,f),calls)),false)
   assert(!f.reserve(permit,TRAVEL))
   assert(!f.port.maySend(f.me,TRAVEL,true))
   assert.equal(new Set(calls).size,calls.length)
   assert.deepEqual(readdirSync(f.dir),[])
 }
})
test('a personal not-in-party status cancels a gather and preserves subsequent voluntary invitations',()=>{
 const f=fixture()
 const permit=invitedToTravel(f)
 assert(f.status(solo))
 assert(!f.view()?.gather&&!f.view()?.partnerReady&&!f.view()?.permit)
 assert(!f.reserve(permit,TRAVEL))
 f.add(1000)
 f.notice('MC_PARTY_EVENT '+JSON.stringify({schemaVersion:1,event:'party_invite',fromName:mate.name,fromUuid:mate.uuid,toName:user.name,toUuid:user.uuid}))
 assert.equal(f.view().verifyNotice,'invite')
 assert(f.status());assert(!f.view()?.gather)
 assert.equal(f.view().phase,'plan')
 assert(f.plan());assert.equal(f.view().phase,'decide')
 assert.deepEqual(readdirSync(f.dir),[])
})
test('one model decision survives exact personal revalidation, unknown delivery never repeats',async()=>{
 const f=fixture(),permit=invitedToTravel(f),calls=[]
 assert(await f.port.confirmApproach(permit,()=>f.me,checkTravel(f,null,calls)))
 assert.deepEqual(calls,['party.status','party.roster','trial.status'])
 assert(f.reserve(permit,TRAVEL))
 assert(f.port.maySend(f.me,TRAVEL,true))
 f.notice('[队伍 completed] 已被移出')
 assert(!f.port.maySend(f.me,TRAVEL,true))
 f.port.finish()
 const next=fixture(f.dir)
 next.pair();next.trial(away)
 assert.equal(next.view().phase,'check-only')
 assert(!next.reserve(permit,TRAVEL))
})
test('the real package advertises bounded party reads with the stock integrity check and gates new writes by SDK capability',async()=>{
 const f=fixture()
 const opts={cfg:{...structuredClone(MYMC_DEFAULTS),enabled:false,host:'fixture.invalid',username:user.name},dataDir:f.dir,agentName:'Fixture',log:nullLogger()}
 const w=createPartyWorld(opts),r=new MymcAgentRuntime(opts,w)
 assert.equal(w.requireProtectSupport,true)
 const server=createMinecraftMcpServer(r,'test',{turnOwnership:'host',catalog:'compact'})
 const [a,b]=InMemoryTransport.createLinkedPair(),c=new Client({name:'offline',version:'1'})
 await server.connect(a);await c.connect(b)
 try{
  const all=(await c.listTools()).tools
  const schema=name=>all.find(t=>t.name==='mymc_'+name)?.inputSchema?.properties
  for(const selector of [selectors.invitation,'party.plan',selectors.roster,'trial.status','journal'])
    assert(schema('query').query.enum.includes(selector),selector)
  assert.equal(!!schema('command')?.partyPermit,actionSupport)
  assert(!all.some(t=>t.name.includes('console')))
 }finally{await c.close();await server.close()}
})
test('real engine refuses bare acceptance and never invokes new actions on SDK without final pre-send admission',async()=>{
 const f=fixture(),h=mock(f),partyPermit=f.ready()
 assert((await h.command({command:ACCEPT})).failed)
 assert.deepEqual(h.sent,[])
 const res=await h.command({command:ACCEPT,partyPermit})
 assert.equal(h.sent.length,actionSupport?1:0)
 if(!actionSupport)assert(res.failed)
 assert((await h.command({command:ACCEPT,partyPermit})).failed)
 assert.equal(h.sent.length,actionSupport?1:0)
})

import {partyContext} from '../src/qiandengji/party-context.mjs'
import {needsPartyAdapter} from '../src/qiandengji-access.mjs'
import {QIANDENGJI_SERVER_QUERIES as installed} from 'agent-mc-qiandengji'
test('stand down for an upstream party pack, an existing owner, a generic server or a one-shot goal',()=>{
  const cfg={serverPack:'qiandengji',goal:'live',autonomy:{mode:'continuous'}}
  const defs=[{id:'trial.status'}]
  assert(needsPartyAdapter(cfg,defs))
  assert(!needsPartyAdapter(cfg,[...defs,{id:'party.status'}]))
  assert(!needsPartyAdapter(cfg,defs,true))
  for(const override of [{managedGoals:true},{minecraft:{provider:'java-client'}},{serverPack:'none'},
     {goal:''},{autonomy:{mode:'continuous',partyAssist:false}},{autonomy:{mode:'manual'}}])
    assert(!needsPartyAdapter({...cfg,...override},defs))
  assert.equal(needsPartyAdapter(cfg,installed),!!selectors)
  assert.equal(partyContext({tools:[]}),undefined)
})
function host({writable=false,reply=solo}={}){
 const d={position:[1,2,3],identity:['realm','self'],route:{generation:3,windowOpen:false,cursorOccupied:false,fighting:false},
  sampledAtMs:9950,health:20,food:16}
 const frame={ready:true,nowMs:10000,execution:{phase:'started',run:'run',generation:1},
   goal:{id:'goal',phase:'active',activation:'armed'},facts:{decisionStability:d,world:{key:world}}}
 const calls=[]
 const ctx=partyContext({tools:[{name:'mymc_query'},{name:'mymc_command'}],current:()=>frame,actionSupport:writable,selectors,
   eligible:f=>!f.blocked,read:async input=>{
     calls.push(input.query)
     if(reply==='unknown')throw Error('unavailable')
     return {data:{query:input.query,phase:'replied',outcomeUnknown:false,requestId:'q',reply:{ok:true,data:reply}}}
   }})
 return {ctx,frame,calls,d,step:()=>ctx.prepare(frame,new AbortController().signal)}
}
test('one personal party lookup per safe connection, no retry or second controller',async()=>{
 for(const reply of [solo,'unknown']){
  const h=host({reply})
  assert(await h.step())
  assert(!await h.step())
  assert.deepEqual(h.calls,[selectors.invitation])
  assert.equal(h.ctx.stats.unresolved,Number(reply==='unknown'))
 }
 const h=host({reply:joined})
 assert(await h.step())
 h.frame.facts.partyOpportunity={phase:'roster',peer:mate.name,at:h.frame.nowMs}
 assert(await h.step())
 assert.deepEqual(h.calls,[selectors.invitation,selectors.roster])
})
test('a verified arena notice can run only three reads, revocation removes the choice immediately',async()=>{
 for(const writable of [false,true]){
  const h=host({writable:true}),readOnly=host()
  const start={at:10000,noticeAt:9800,phase:'status',verifyNotice:'gather',gather:{goal:'arena',leaderName:mate.name}}
  const v=h.frame.facts.partyOpportunity={...start}
  h.d.health=10
  assert(!await h.step())
  assert.equal(h.ctx.text(),'')
  h.d.health=20
  assert(await h.step())
  Object.assign(v,{phase:'roster',peer:mate.name})
  assert(await h.step())
  Object.assign(v,{phase:'trial',partnerReady:true,gather:{...v.gather,confirmed:true,at:v.noticeAt}})
  assert(await h.step())
  assert.deepEqual(h.calls,[selectors.invitation,selectors.roster,'trial.status'])
  Object.assign(v,{phase:'approach',permit:'a-checked-permit',command:TRAVEL})
  readOnly.frame.facts.partyOpportunity=v
  assert.equal(!!JSON.parse((writable?h:readOnly).ctx.text()).choice,writable)
  h.frame.blocked=true
  assert.equal(h.ctx.text(),'')
  h.frame.blocked=false
  delete h.frame.facts.partyOpportunity
  assert.equal(h.ctx.text(),'')
  assert(!await h.step())
 }
})

import {combinePartyQueries,readPartyQuery} from '../src/qiandengji/party-selectors.mjs'
test('the #218 roster parser retains its own long typed roster while the guild invitation keeps a distinct selector',async()=>{
 const f=fixture(),native=installed.find(x=>x.id==='party.status')
 const exact=native??{id:'party.status',command:(args)=>!args.length?'/mycli social party status --json':null,
   matchReply:line=>{
    const raw=JSON.parse(line.slice('MC_PARTY_STATE '.length))
    if(raw.action!=='status'||raw.queryOnly!==true)return null
    const {padding,partyId,...safe}=raw
    return {ok:true,data:safe}
   }}
 const list=combinePartyQueries([exact],()=>f.me,f.port)
 assert.equal(new Set(list.map(x=>x.id)).size,list.length)
 const status=list.find(x=>x.id==='party.status')
 const guild=list.find(x=>x.id==='party.invitation')
 assert.equal(guild.command([]),'/mycli guild party status --json')
 assert(guild.matchReply('MC_RPG '+JSON.stringify(joined),[],user.name)?.ok)
 assert.equal(status.command([]),'/mycli social party status --json')
 const row={...roster,padding:'x'.repeat(12000),leaderUuid:mate.uuid,type:'party',queryOnly:true,memberCount:2}
 const line='MC_PARTY_STATE '+JSON.stringify(row)
 assert.equal(status.matchReply('MC_PARTY_STATE '+JSON.stringify({...row,action:'gather'}),[],user.name),null)
 const official=exact.matchReply(line,[],user.name)
 assert(official?.ok)
 const reply=status.matchReply(line,[],user.name)
 assert.deepEqual(reply,official)
 assert.equal(reply.data.roster.length,2)
 assert.equal(reply.data.padding,undefined)
 assert(f.view().partnerReady)
 const original={data:{query:'party.status',reply,requestId:'kept'}}
 const internal=await readPartyQuery({query:'party.roster'},{invitation:'party.invitation',roster:'party.status'},q=>{
  assert.equal(q.query,'party.status');return original
 })
 assert.equal(original.data.query,'party.status')
 assert.equal(internal.data.query,'party.roster')
 assert.equal(internal.data.reply,reply)
 assert.equal(internal.data.requestId,'kept')
})
test('unknown party selectors always stand down for the upstream pack',()=>{
 for(const defs of [[{id:'party.status',command:()=>'/mycli something',matchReply(){}}],[{id:'party.gather'}],[{id:'party.plan'}]]){
  assert.equal(combinePartyQueries(defs),defs)
 }
})

test('a verified invitation presents one optional decision and never asks to repeat its preflight', async()=>{
 for (const phase of ['decide','recheck']) {
   for (const writable of [false,true]) {
     const h=host({writable})
     h.frame.facts.partyOpportunity={phase,peer:mate.name,at:h.frame.nowMs,noticeAt:9900,command:ACCEPT,permit:'one-choice'}
     const visible=JSON.parse(h.ctx.text())
     assert.equal(visible.read,undefined)
     assert.equal(visible.onlineRoster,false)
     if(writable) {
       assert.match(visible.decision,/暂缓或谢绝/)
       assert.match(visible.decision,/无需重查/)
       assert.equal(visible.choice.args.partyPermit,'one-choice')
       assert.equal(visible.choice.args.command,ACCEPT)
     } else {
       assert.equal(visible.decision,undefined)
       assert.equal(visible.choice,undefined)
     }
     assert.deepEqual(h.calls,[])
     h.d.route.fighting=true
     assert.equal(h.ctx.text(),'')
   }
 }
})

test('reconnect with a real personal pending invitation checks the plan once, never admits the invitation',async()=>{
 const h=host({writable:true,reply:state}),f=fixture()
 assert(await h.step())
 assert(f.status())
 const v=f.view()
 assert.equal(v.phase,'plan')
 h.frame.facts.partyOpportunity={...v,at:h.frame.nowMs}
 assert(await h.step());assert(!await h.step())
 assert.deepEqual(h.calls,[selectors.invitation,'party.plan'])
 assert.equal(f.view().permit,undefined)
 for(const edit of [
   (h,v)=>v.pair='other',
   (h,v)=>v.peer='Other',
   (h,v)=>v.names=[user.name,mate.name],
   (h,v)=>v.noticeAt=h.frame.nowMs,
   (h,v)=>h.d.route.fighting=true,
   (h,v)=>h.frame.nowMs+=11000,
   (h,v)=>h.frame.facts.world.key='other'
 ]){
   const fresh=host({writable:true,reply:state})
   assert(await fresh.step())
   const next=fresh.frame.facts.partyOpportunity={...v,at:fresh.frame.nowMs}
   edit(fresh,next);await fresh.step()
   assert(!fresh.calls.includes('party.plan'))
 }
})

test('post-accept verification is a one-shot personal read even with a recent invitation, never a second acceptance',async()=>{
 for(const known of [true,false]){
   const h=host({writable:true,reply:joined}),f=fixture()
   const ticket=f.ready()
   assert(f.reserve(ticket))
   assert(f.port.maySend(f.me,ACCEPT,true))
   f.port.finish({data:{status:'client_submitted',outcomeUnknown:!known}})
   f.add(600)
   const v=f.view()
   assert.equal(v.phase,'check-only')
   assert(!v.permit)
   assert.equal(v.verifyNotice,known?'receipt':undefined)
   h.frame.facts.partyOpportunity={...v,at:h.frame.nowMs,noticeAt:h.frame.nowMs-600}
   assert.equal(await h.step(),known)
   assert(!await h.step())
   assert.deepEqual(h.calls,known?[selectors.invitation]:[])
   assert(!f.reserve(ticket))
 }
})

test('a gather arriving while the accept result is unverified still enables authenticated reads, with no consent',async()=>{
 const f=fixture(),h=host({writable:true})
 const token=f.ready()
 assert(f.reserve(token));f.port.finish({data:{status:'client_submitted'}})
 f.add(30000)
 f.notice(gather({goal:'arena',joinCommand:'/mycli goto arena'}))
 const v=f.view()
 assert.equal(v.verifyNotice,'gather')
 assert(!v.permit)
 assert(!v.gather.confirmed)
 h.frame.facts.partyOpportunity={...v,at:h.frame.nowMs,noticeAt:h.frame.nowMs-100}
 assert(await h.step())
 assert.deepEqual(h.calls,[selectors.invitation])
 f.pair()
 assert(f.view().gather.confirmed)
 assert(!f.view().permit)
 assert(!f.reserve(token))
 f.trial(away)
 assert.equal(f.view().phase,'approach')
 assert(!f.reserve(f.view().permit,TRAVEL))
 const other=fixture()
 assert(other.reserve(other.ready()));other.port.finish()
 other.notice(gather({goal:'arena',joinCommand:'/mycli goto arena',leaderName:'Other',leaderUuid:team}))
 assert.equal(other.view().phase,'check-only')
 assert.equal(other.view().verifyNotice,undefined)
})

test('a slow choice must refresh all three personal receipts within the original short dispatch window',async()=>{
 const f=fixture(),token=invitedToTravel(f),calls=[]
 f.add(26000)
 assert(f.view().refreshRequired)
 assert(!f.reserve(token,TRAVEL))
 assert(!f.port.maySend(f.me,TRAVEL,true))
 assert(await f.port.confirmApproach(token,()=>f.me,checkTravel(f,()=>f.add(1200),calls)))
 assert.deepEqual(calls,['party.status','party.roster','trial.status'])
 assert(f.reserve(token,TRAVEL))
 assert(f.port.maySend(f.me,TRAVEL,true))
 f.add(8400)
 assert(!f.port.maySend(f.me,TRAVEL,true))
 for(const change of [
  (g)=>g.add(45000), (g)=>g.notice('MC_PARTY_EVENT {"schemaVersion":1,"event":"party_removed"}'),
  (g)=>g.me.online=[user], (g)=>g.me.scope='different', (g)=>g.status(solo)
 ]){
   const g=fixture(),ticket=invitedToTravel(g)
   g.add(19000);change(g)
   assert(!await g.port.confirmApproach(ticket,()=>g.me,checkTravel(g,()=>{},[])))
   assert(!g.reserve(ticket,TRAVEL))
 }
 const late=fixture(),key=invitedToTravel(late)
 late.add(18000)
 assert(!await late.port.confirmApproach(key,()=>late.me,checkTravel(late,()=>late.add(4000),[])))
 assert(!late.reserve(key,TRAVEL))
})

test('only the verified personal pair can be offered to the native planner as a collaboration',()=>{
 const h=host({writable:true})
 const v=h.frame.facts.partyOpportunity={phase:'decide',peer:mate.name,at:10000,permit:'fresh',command:ACCEPT}
 let a=h.ctx.activity()
 assert.equal(a.options[0].kind,'prepare')
 assert.equal(a.stageId,undefined)
 assert.equal(a.goalOptionId,undefined)
 assert(!a.options[0].partnerReady)
 Object.assign(v,{phase:'approach',gather:{goal:'arena',confirmed:false},command:TRAVEL,partnerReady:true})
 assert.equal(h.ctx.activity().options[0].kind,'inspect')
 v.gather.confirmed=true
 a=h.ctx.activity({action:{args:{partyPermit:'fresh'}}})
 assert.equal(a.goalOptionId,null)
 assert.equal(a.options[0].kind,'cooperate')
 assert.equal(a.options[0].partnerReady,true)
 h.d.route.fighting=true
 assert.equal(h.ctx.activity(),undefined)
 h.d.route.fighting=false
 h.frame.nowMs+=4000
 assert.equal(h.ctx.activity(),undefined)
 assert.deepEqual(h.calls,[])
})
