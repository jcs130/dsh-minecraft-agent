import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {MYMC_DEFAULTS,MymcAgentRuntime} from 'agent-mc-qiandengji'
import {nullLogger} from 'agent-mc-world/client'
import {createMinecraftMcpServer} from 'agent-mc-world/mcp'
import {Client} from '@modelcontextprotocol/sdk/client/index.js'
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js'
import {createPartyWorld} from '../src/qiandengji/party-world.mjs'
import {companionSurface,companionFilters} from '../src/qiandengji/companion-surface.mjs'
import {selectTools} from '../src/harness-budget.mjs'

const before='mymc_maids',after='mymc_companions'
const id='00000000-0000-4000-8000-000000000001'
const operationId='op-uuid-maidId-123'
const spec={name:before,tags:['read','write'],parameters:{properties:{maidId:{type:'string'}},required:['maidId']}}
function fixture(reply,tools=[spec]){
 const calls=[]
 class Runtime{
   #tools=tools
   tools(){return this.#tools}
   inspectCall(name,args){return {name,args}}
   async call(name,args,meta){calls.push({name,args,meta});return typeof reply==='function'?reply():reply}
   untouched(){return this.#tools}
 }
 const client=new Runtime()
 return {calls,client,view:companionSurface(client)}
}
test('legacy catalog, official typed receipt and one unchanged operation ID in both directions',async()=>{
 const op={operationId,maidId:id,status:'unknown',action:'chat',goalCompleted:false}
 const quote='a player said maidId mc_maids 女仆'
 const footer='女仆 operationId='+operationId+' · unknown。\n用 mc_maids {action:"receipt",maidId:"'+id+'",operationId:"'+operationId+'",operationAction:"chat"} 查询原结果。'
 const raw={text:quote+'\n'+footer,failed:true,data:{maidOperation:op,requestId:'abc',speaker:quote}}
 const {view,calls,client}=fixture(raw)
 assert.equal(view.untouched()[0],spec)
 const tool=view.tools()[0]
 assert.equal(tool.name,after)
 assert.deepEqual(tool.parameters.required,['companionId'])
 assert.deepEqual(tool.tags,spec.tags)
 const args={action:'receipt',operationId,operationAction:'chat',companionId:id},meta={requestId:'stable'}
 const r=await view.call(after,args,meta)
 assert.equal(calls.length,1)
 assert.deepEqual(calls[0],{name:before,args:{action:'receipt',operationId,operationAction:'chat',maidId:id},meta})
 assert.equal(r.failed,true);assert.equal(r.data.companionOperation.operationId,operationId)
 assert.equal(r.data.companionOperation.companionId,id);assert.equal(r.data.speaker,quote)
 assert.ok(r.text.startsWith(quote+'\n伙伴 operationId='+operationId))
 assert.ok(r.text.includes('mymc_companions {action:"receipt",companionId:'))
 assert.equal(raw.data.maidOperation.maidId,id);assert.equal(client.tools()[0].name,before)
 await assert.rejects(view.call(after,{...args,maidId:id}),/Only one/)
 assert.equal(view.inspectCall(after,args).args.maidId,id)
 assert.equal(calls.length,1)
})
test('modern names win, legacy filters survive, no extra command or automatic retry',async()=>{
 const modern={name:after}
 const {client,view}=fixture({},[modern])
 assert.equal(client,view)
 const both=fixture({},[spec,modern])
 assert.deepEqual(both.view.tools(),[modern])
 const args={action:'list'}
 await both.view.call(after,args)
 assert.equal(both.calls[0].name,after)
 assert.equal(both.calls[0].args,args)
 const opts=companionFilters({include:[after],exclude:[before]})
 assert.deepEqual(selectTools([modern],opts),[])
 const missing=fixture(()=>{throw Error('unknown transport result')})
 await assert.rejects(missing.view.call(after,{action:'chat',requestId:'one',companionId:id}),/unknown/)
 assert.equal(missing.calls.length,1)
 assert.equal(missing.calls[0].args.requestId,'one')
})
test('personal roster and trial census only change typed fields and never raise participant counts',async()=>{
 const d={phase:'replied',query:'party.status',requestId:'same',reply:{data:{companion:{maidId:id,name:'maidId'},members:[]}}}
 const {view}=fixture({text:'raw',data:d})
 const r=await view.call('mymc_query',{query:'party.status'})
 assert.deepEqual({...r.data.reply.data.companion},{companionId:id,name:'maidId'})
 assert.deepEqual(r.data.reply.data.members,[])
 assert.equal(d.reply.data.companion.maidId,id)
 for(const conflict of [false,true]){
  const data={...d,query:'trial.status',reply:{data:{presentPlayers:1,presentMaidAgents:2,...(conflict?{presentCompanions:1}:{})}}}
  const ctx=fixture({text:'raw',data})
  const {data:x}=await ctx.view.call('mymc_query_receipt',{requestId:'same'})
  assert.equal(x.reply.data.presentPlayers,1)
  assert.equal(x.reply.data.presentCompanions,conflict?undefined:2)
  assert.equal(x.reply.data.companionCountConflict,conflict?true:undefined)
  assert.equal(x.requestId,'same')
 }
})
test('the installed pack exposes exactly one DSH companion tool and the corresponding help over offline MCP',async()=>{
 const opts={cfg:{...structuredClone(MYMC_DEFAULTS),enabled:false,host:'fixture.invalid',username:'Fixture'},dataDir:await mkdtemp(join(tmpdir(),'companion-dsh-')),agentName:'Fixture',log:nullLogger()}
 const raw=new MymcAgentRuntime(opts,createPartyWorld(opts))
 // Test the real pack's local guide without starting a network connection.
 const localGuide=raw.tools().find(t=>t.name==='mymc_guide')
 const inherited=raw.call.bind(raw)
 raw.call=(name,args,...rest)=>name===localGuide.name?localGuide.handler(args,{}):inherited(name,args,...rest)
 const r=companionSurface(raw)
 const server=createMinecraftMcpServer(r,'test',{turnOwnership:'host',catalog:'compact'})
 const [a,b]=InMemoryTransport.createLinkedPair(),c=new Client({name:'offline',version:'1'})
 await server.connect(a);await c.connect(b)
 try{
  const all=(await c.listTools()).tools
  for(const tools of [r.tools(),all,selectTools(all)]){
    assert.deepEqual(tools.filter(t=>[before,after].includes(t.name)).map(t=>t.name),[after])
    const t=tools.find(t=>t.name===after)
    assert.ok((t.inputSchema??t.parameters).properties.companionId)
    assert.doesNotMatch(JSON.stringify(t),/maidId|mc_maids|女仆/)
  }
  const call=async(name,args)=>c.callTool({name,arguments:args})
  const help=await call('mymc_tool_help',{name:after,full:true})
  assert.notEqual(help.isError,true);assert.match(JSON.stringify(help),/companionId/)
  const topics=all.find(t=>t.name==='mymc_guide').inputSchema.properties.topic.enum
  assert.ok(topics.includes('companions')&&!topics.includes('maids'))
  const guide=await call('mymc_guide',{topic:'companions'})
  assert.notEqual(guide.isError,true)
  assert.match(guide.structuredContent.text,/伙伴/)
  assert.doesNotMatch(guide.structuredContent.text,/maidId|mc_maids|女仆/)
  const index=await call('mymc_guide',{topic:'index'})
  assert.match(index.structuredContent.text,/companions：伙伴/)
 }finally{await c.close();await server.close()}
})


import {companionEventView} from '../src/qiandengji/companion-surface.mjs'
test('World typed roster rows and status replies preserve the original selector and correlation',async()=>{
 for(const query of ['party.roster','party.status','party.invitation']){
   const quote='玩家 maidId 与女仆是名字'
   const row={roster:[{name:quote,companion:{maidId:id}}],memberDetails:[{companion:{maidId:id,companionId:'other'}}],companion:{maidId:id},presentPlayers:1}
   const receipt={phase:'replied',query,requestId:'reply-1',reply:{data:row,text:'MC_PARTY_STATE '+JSON.stringify(row)}}
   const before=structuredClone(receipt)
   const {view}=fixture({data:receipt,text:'typed\n'+JSON.stringify(receipt)})
   const result=await view.call('mymc_query_receipt',{requestId:'reply-1'})
   const d=result.data
   assert.equal(d.query,query)
   assert.equal(d.requestId,'reply-1')
   assert.deepEqual(d.reply.data.roster[0],{name:quote,companion:{companionId:id}})
   assert.deepEqual(d.reply.data.companion,{companionId:id})
   assert.deepEqual(d.reply.data.memberDetails[0].companion,{identityConflict:true})
   assert.equal(d.reply.data.presentPlayers,1)
   assert.deepEqual(JSON.parse(result.text.split('\n')[1]),d)
   assert.deepEqual(receipt,before)
   const foreign=fixture({data:receipt,text:'other\n'+JSON.stringify({...receipt,requestId:'reply-2'})})
   assert.equal((await foreign.view.call('mymc_query',{query})).text,'other\n'+JSON.stringify({...receipt,requestId:'reply-2'}))
 }
})
test('only authenticated native server notices receive the optional World companion labels',()=>{
 const text='[MC 系统] [女仆·恢复] 同伴 已再次确认原UUID存活；观察于现场'
 const event={text,origin:'external',type:'mymc.chat',meta:{channel:'system',executionFeedback:{kind:'server-message'}}}
 const view=companionEventView(event)
 assert.match(view.text,/伙伴·恢复/)
 assert.equal(event.text,text)
 for(const other of [{...event,origin:'self'},{...event,type:'mc.chat'},{...event,meta:{channel:'system'}},
   {...event,meta:{...event.meta,channel:'public'}},{...event,text:'玩家引用 '+text}])assert.equal(companionEventView(other),other)
})
