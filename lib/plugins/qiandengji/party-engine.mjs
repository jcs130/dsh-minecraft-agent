// This optional server pack is loaded inside the existing MinecraftWorldProxy worker.
import {EngineWorld,SERVER_TOOLS} from 'agent-mc-qiandengji/engine'
import {QIANDENGJI_SERVER_QUERIES} from 'agent-mc-qiandengji'
import {serverQueryTool,readWorldIdentity,MINECRAFT_TOOL_DECLS} from 'agent-mc-world/extension'
import {PartySession,ACCEPT,TRAVEL,isMeeting} from './party.mjs'
import {PARTY_CHAT,replyArgs} from './party-reply.mjs'
import {combinePartyQueries,readPartyQuery} from './party-selectors.mjs'
import {partySelectors} from '../qiandengji-access.mjs'
export const selectors=partySelectors(QIANDENGJI_SERVER_QUERIES)
// A published SDK without the final pre-send veto can expose only reads.
export const actionSupport=typeof EngineWorld.prototype.extensionCommandAdmission==='function'
const command=t=>({...t,parameters:{...t.parameters,properties:{...t.parameters.properties,
  partyPermit:{type:'string',maxLength:36,description:'Only with a current verified party choice.'},
  partyText:{type:'string',maxLength:42,description:'Only when offered a verified native party reply.'}}}})
export const declarations=[...SERVER_TOOLS.filter(x=>x.name!=='mc_query'),
  serverQueryTool(combinePartyQueries(QIANDENGJI_SERVER_QUERIES)),
  ...(actionSupport?[command(MINECRAFT_TOOL_DECLS.find(x=>x.name==='mc_command'))]:[])]
const blocked=()=>({failed:true,text:'队伍、本人状态或限时邀请不匹配。不要重发，只查 party.invitation 和原请求。'})
const specific=c=>typeof c==='string'&&(/^\/mycli\s+(guild|social)\s+party\b/i.test(c)||/^\/mycli\s+(?:arena|试炼)\s+(?:start|rest|checkpoint|驿站)\b/i.test(c))
export class PartyEngine extends EngineWorld{
 constructor(options){
   super(options)
   const peers=actionSupport&&options.cfg?.serverSafety?.publicChat!==false
     ? options.extension?.config?.partyReplyPeers : undefined
   this.team=new PartySession(actionSupport?options.dataDir:undefined,Date.now,peers)
 }
 identity(){
   const b=this.bridge?.bot,world=b&&readWorldIdentity(b)
   if(!b?.player?.uuid||!b.username||b._client?.state!=='play'||!this.bridge?.connectionState?.ready||
      this.shuttingDown||!world?.key||world.key==='*')return
   const owner=JSON.stringify([this.realmKey(),b.player.uuid])
   const scope=JSON.stringify([owner,this.connectionGeneration,world.key,world.uuid,world.revision,this.executionEpoch])
   return {name:b.username,uuid:b.player.uuid,world:world.key,worldUuid:world.uuid,owner,scope,
     online:Object.entries(b.players??{}).map(([name,p])=>({name,uuid:p?.uuid}))}
 }
 idle(){
   const b=this.bridge?.bot,q=this.executor?.status()
   if(!b||!q||q.running||q.hold||q.waiting?.length!==0||b.currentWindow||b.inventory?.selectedItem||
    b.isSleeping||b.usingHeldItem||this.reflexes?.environmentOwnerKind||this.bodyInhibitReason||this.combat?.active||
    !(b.health>=16)||!(b.food>=10))return false
   const f=super.requestFacts(),d=f?.decisionStability
   return !!d?.guards&&!d.guards.pending&&!d.guards.nativePending&&!d.route?.fighting&&!d.route?.task&&
     f.performanceActivity?.mode==='idle'&&f.world?.key===this.identity()?.world
 }
 serverQueryDefinitions(){
   return combinePartyQueries(super.serverQueryDefinitions(),()=>this.identity(),this.team)
 }
 extensionServerFeedback(text){
   super.extensionServerFeedback(text)
   this.team?.notice(text,this.identity())
 }
 requestFacts(){
   const f=super.requestFacts()
   if(!f||!this.team)return f
   const view=this.team.view(this.identity())
   const {scope,...safe}=view??{}
   return view?{...f,partyOpportunity:safe}:f
 }
 extensionCommandAdmission(text){
   const denied=super.extensionCommandAdmission?.(text)
   if(denied)return denied
   if(text==='/mycli guild party status --json'||text==='/mycli social party status --json'||
     /^\/mycli guild party plan [a-zA-Z0-9_]{3,16} [a-zA-Z0-9_]{3,16} --json$/.test(text))return null
   if(text===ACCEPT||isMeeting(text)||text===TRAVEL&&this.team?.pending||text?.startsWith(PARTY_CHAT+' ')){
     return this.team?.maySend(this.identity(),text,this.idle())?null:blocked().text
   }
   return specific(text)?blocked().text:null
 }
 tools(){
  return super.tools().map(t=>{
   if(t.name!=='mc_command')return t
   if(!actionSupport)return {...t,handler:(args,ctx)=>{
     if(args?.partyPermit!==undefined||args?.partyText!==undefined||specific(args?.command)||isMeeting(args?.command))return blocked()
     return t.handler(args,ctx)
   }}
   return {...command(t),handler:async(args,ctx)=>{
     if(args?.partyText!==undefined||args?.command===PARTY_CHAT){
       if(!replyArgs(args))return blocked()
       const current=()=>!ctx?.signal?.aborted&&this.idle()?this.identity():undefined
       const read=q=>readPartyQuery(q,selectors,input=>this.queryServer(input,ctx?.signal))
       if(!await this.team.reserveReply(args,current,read))return blocked()
       let result
       try{
         const line=this.team.pending?.command,me=current()
         if(!me||!this.team.maySend(me,line,true))return blocked()
         result=await t.handler({action:'run',command:line},ctx)
         if(!result||typeof result!=='object')return result
         return {...result,data:{...result.data,channel:'party',localAttemptId:args.partyPermit,
           recipientConfirmed:false,retryable:false}}
       }finally{this.team.finish(result)}
     }
     if(!args?.partyPermit&&args?.command!==ACCEPT){
       if(Object.hasOwn(args??{},'partyPermit')||specific(args?.command)||isMeeting(args?.command))return blocked()
       return t.handler(args,ctx)
     }
     if(args?.action!=='run'||(![ACCEPT,TRAVEL].includes(args.command)&&!isMeeting(args.command))||!args.partyPermit||
       Object.keys(args).some(k=>!['action','command','partyPermit'].includes(k)))return blocked()
     const read=q=>readPartyQuery(q,selectors,input=>this.queryServer(input,ctx?.signal))
     if(args.command===TRAVEL){
       const current=()=>!ctx?.signal?.aborted&&this.idle()?this.identity():undefined
       if(!await this.team.confirmApproach(args.partyPermit,current,read))return blocked()
     }
     if(isMeeting(args.command)){
       const current=()=>!ctx?.signal?.aborted&&this.idle()?this.identity():undefined
       if(this.team.view(current())?.command!==args.command||
          !await this.team.confirmMeeting(args.partyPermit,current,read))return blocked()
     }
     if(args.command===ACCEPT&&this.team.view(this.identity())?.phase==='recheck'){
       const current=()=>!ctx?.signal?.aborted&&this.idle()?this.identity():undefined
       if(!await this.team.refreshDecision(args.partyPermit,current,read))return blocked()
     }
     if(ctx?.signal?.aborted||!this.team.reserve(this.identity(),args.command,args.partyPermit,this.idle()))return blocked()
     let result
     try{
       result=await t.handler({command:args.command,action:'run'},ctx)
       // A local request reference is never a party ID or an admission receipt.
       return typeof result==='object'&&result?{...result,data:{...result.data,localAttemptId:args.partyPermit}}:result
     }finally{this.team.finish(result)}
    }}
  })
 }
}
export const createEngine=opts=>new PartyEngine(opts)
