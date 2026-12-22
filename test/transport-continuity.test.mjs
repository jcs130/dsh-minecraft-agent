import test from 'node:test'
import assert from 'node:assert/strict'
import {AutonomousContinuation, AutonomousWake, CoreGoalAdvice, continuationGate} from '../src/harness-autonomy.mjs'

const now=1800000000000
const craft={skill:'craft',item:'iron_chestplate',count:1}
const frame=()=>({nowMs:now,ready:true,goal:{id:'host',revision:5,phase:'active',activation:'armed',objective:'survey'},
 execution:{run:'one',phase:'started',generation:1,pendingCalls:0,pendingTactics:0,activeCount:0,detachedCount:0},
 facts:{run:'one',world:{key:'fixture:field',revision:1,source:'vanilla-login'},
   decisionStability:{sampledAtMs:now,identity:['test','person'],health:20,food:18,guards:{},
      route:{worldRevision:1,generation:3,fighting:false,windowOpen:false,cursorOccupied:false,risks:[],waiting:[]}},
   decision:{sampledAtMs:now,state:{connection:{ready:true},health:20,food:18,constraints:{body:null,grounded:true},
     action:{task:null,queued:0,fighting:false}}},
   liveQueue:{observedAt:now,running:null,hold:null,waiting:[]},
   performanceActivity:{scopeId:'live',mode:'idle',observedAt:now},
   readiness:{at:now},options:{schema:'minecraft-options/v1',context:{sampledAt:new Date(now).toISOString(),freeSlots:1}},
   idleWork:{sampledAtMs:now,goal:{slot:3,revision:8,total:4,completed:1},
     preparation:{kind:'craft',free:1,iron:20,cost:8,note:'核实已有材料与空位',steps:[{skill:'craft',item:craft.item},{skill:'equip',item:craft.item}]}}}})
// One previous goal turn has an acknowledged single walk. The next turn
// fails before the model returns any content. Its request cannot be replayed.
function transportDuringWalk({enabled=true,mutate=()=>{},partial=false,liveError=true,changeError=x=>x,lookup,early=false,intervene=false}={}){
 const f=frame(),a=new CoreGoalAdvice({acceptedIdleWork:()=>true, ActivityPlanner:class {}}),g=f.goal,w=f.facts
 const session={id:'one',seq:3},agent={id:'one',session,status:'idle',inbox:{nextTurn:[],nextStep:[]}}
 Object.assign(f,{agent,agents:{roots:()=>[agent],list:()=>[agent],get:()=>agent}})
 const config={goal:g.objective,autonomy:{mode:'continuous'},autonomousWake:true,recoverMaxTokens:true,recoverModelTransport:enabled}
 const c=new AutonomousContinuation({config}),wake=new AutonomousWake({config,sessionId:'one',advice:a,continuation:c,lookupTask:lookup})
 c.now=()=>f.nowMs
 Object.assign(g,{roundsStarted:5,maxGoalRounds:40})
 Object.assign(f.execution,{revision:'before',scope:'runtime-receipts',protocol:'agent-mc-execution-state/v1'})
 c.bind(g);wake.bind(g)
 const move={queue:'append',steps:[{skill:'goto',at:[9,9],walkOnly:true}]},owner=a.capture(f,'mymc_do',move)
 const receipt={kind:'task',id:'native:5',phase:'accepted',terminal:false,goalCompleted:false,evidence:{localId:5}}
 Object.assign(f.execution,{revision:'running',active:[receipt],activeCount:1})
 w.liveQueue.running={id:5,stepIndex:0,stepCount:1,skill:'goto',travel:{dimension:w.world.key,destination:[9,64,9]}}
 Object.assign(w.decisionStability.route,{task:{id:5},environment:null})
 w.performanceActivity.mode='travel'
 a.observe(f,'mymc_do',move,{execution:receipt},null,owner)
 assert.equal(a.ownedWalk(f),'native:5')
 const ctrl=new AbortController(),m=wake.maxTokens,calls=[]
 mutate(f)
 m.enter({agent,turn:7,step:1,signal:ctrl.signal,messages:[{source:{kind:'goal',goalId:g.id,revision:g.revision,round:6}}]},()=>f)
 g.roundsStarted=6
 const failure={code:'TRANSPORT'}
 m.event(session,{seq:1,type:'assistant/attempt',data:{turn:7,step:1,stream:[
   ...(partial?[{type:'chunk',chunk:{type:'text',text:'partial'}}]:[]),
   {type:'chunk',chunk:{type:'finish',reason:{kind:'error',failure}}}]}})
 // DSH raises agent/error before the finally block appends turn/end.
 if (early) {
   const step={type:'step/end',seq:2,data:{turn:7,step:1}}
   session.seq=3; session.eventAt=i=>i===2?step:undefined
   g.activation='disarmed';m.activation(g)
 }
 if(liveError){
   const error=changeError({agent,turn:7,step:1,error:{failure}})
   m.agentError(error)
 }
 const end={seq:intervene?4:3,type:'turn/end',data:{turn:7,reason:{kind:'error',error:failure}}}
 session.seq=end.seq+1;session.eventAt=i=>i===end.seq?end:undefined;g.activation='disarmed'
 if(!early)m.activation(g)
 const retained=m.ended(session,end)

 const tick=(elapsed,flush=()=>{})=>{
  w.liveQueue.observedAt=w.performanceActivity.observedAt=w.decisionStability.sampledAtMs=w.decision.sampledAtMs=f.nowMs=now+elapsed
   // Mineflayer assembles the route a few ms after sampling the queue.
   w.liveQueue.observedAt-=4;w.performanceActivity.observedAt-=4
  return c.tick({agent,goals:{get:()=>g,resume:(who,ref)=>{assert.equal(who,agent);assert.deepEqual(ref,{id:g.id,revision:g.revision})
      calls.push('resume');g.activation='armed';g.revision++}},
   ready:continuationGate({sessionId:'one',read:()=>f,advice:a}),flush:async()=>{calls.push('flush');flush(f)},
   recoverDisarmed:ports=>m.resume(ports,()=>f)})
 }
 const finish=()=>{
   w.liveQueue.running=null;w.decisionStability.route.task=null;w.performanceActivity.mode='idle'
   Object.assign(f.execution,{activeCount:0,active:[],revision:'terminal',latestTerminal:{...receipt,phase:'completed',terminal:true}})
 }
 return {f,tick,ctrl,calls,finish,retained,m}
}
test('transport failure during a previous owned walk waits for the matching terminal and resumes once',async()=>{
 const x=transportDuringWalk()
 assert.equal(x.retained,true)
 assert.equal(await x.tick(30000),false)
 x.finish()
 assert.equal(await x.tick(31000),true)
 assert.equal(await x.tick(35000),false)
 assert.deepEqual(x.calls,['flush','resume','flush'])
 assert.equal(x.m.stats.totalResumes,1)
})
test('walk recovery rejects partial output, other work, unknown outcomes and stale authority',async()=>{
 for(const setup of [{partial:true},{enabled:false},...[
   f=>f.execution.active[0].id='other',f=>f.execution.activeCount++,f=>f.execution.pendingCalls++,
   f=>f.facts.decisionStability.route.fighting=true,f=>f.facts.liveQueue.running.id++,
   f=>f.facts.world.key='other',f=>f.facts.decisionStability.guards.nativePending=true
 ].map(mutate=>({mutate}))])assert.equal(transportDuringWalk(setup).retained,false)
 for(const change of [
   f=>f.execution.latestTerminal.id='other',f=>f.execution.latestTerminal.phase='unknown',
   f=>f.execution.latestTerminal.phase='cancelled',f=>f.execution.latestTerminal.kind='script',
   f=>f.execution.latestTerminal.terminal=false,f=>f.execution.generation++,f=>f.goal.revision++,
   f=>f.facts.world.key='other',f=>f.facts.world.revision++,f=>f.agent.inbox.nextTurn.push({id:'manual'}),
   f=>f.facts.performanceActivity.mode='busy',f=>f.facts.decisionStability.route.fighting=true,
   f=>f.facts.liveQueue.running={id:12},f=>f.facts.decisionStability.route.risks=['lava'],
   f=>f.facts.decision.state.action.task={id:11},f=>f.facts.decision.state.constraints.grounded=false,
   f=>f.facts.decisionStability.health=10,f=>f.facts.decisionStability.food=7
 ]){
   const x=transportDuringWalk();x.finish();change(x.f)
   assert.equal(await x.tick(31000),false,String(change))
   assert.deepEqual(x.calls,[])
 }
 const x=transportDuringWalk();x.finish()
 assert.equal(await x.tick(31000,f=>f.execution.revision='other'),false)
 assert.deepEqual(x.calls,['flush'])
})

test('the live error event only preserves the matching, empty failed attempt',async()=>{
 for(const change of [
   p=>({...p,turn:6}),p=>({...p,step:2}),p=>({...p,agent:{...p.agent}}),
   p=>({...p,error:{failure:{code:'ABORTED'}}}),p=>({...p,error:{message:'TRANSPORT'}})
 ]){
   const x=transportDuringWalk({changeError:change})
   assert.equal(x.retained,false)
   x.finish()
   assert.equal(await x.tick(31000),false)
   assert.deepEqual(x.calls,[])
 }
})
const observed=(x,id='check')=>Object.assign(x.f.execution,{revision:id,
 latestTerminal:{kind:'observation',id,terminal:true,phase:'completed'}})
const walk={kind:'task',id:'native:5',phase:'completed',terminal:true}
test('interleaved status reads must use the exact SDK task, never a second submission', async()=>{
 const ids=[]
 const x=transportDuringWalk({early:true,lookup:id=>{ids.push(id);return walk}})
 assert.equal(x.retained,true)
 for (const elapsed of [500,1500,2200]) assert.equal(await x.tick(elapsed),false)
 x.finish()
 assert.equal(await x.tick(3000),false)
 observed(x)
 assert.equal(await x.tick(12000),false)
 observed(x,'another-read')
 assert.equal(await x.tick(30000),true)
 assert.equal(await x.tick(33000),false)
 assert.deepEqual(x.calls,['flush','resume','flush'])
 assert.ok(ids.length>=2&&ids.every(i=>i===walk.id))
})
test('never use an observation to excuse unresolved work, another task or a changed checkpoint',async()=>{
 for (const value of [null,{...walk,id:'other'},{...walk,phase:'unknown'},{...walk,kind:'script'},{...walk,terminal:false}]){
  const x=transportDuringWalk({liveError:false,lookup:()=>value})
  x.finish();observed(x)
  assert.equal(await x.tick(31000),false)
  assert.deepEqual(x.calls,[])
 }
 const x=transportDuringWalk({liveError:false,lookup:()=>walk})
 x.finish();observed(x)
 assert.equal(await x.tick(31000,()=>observed(x,'race')),false)
 assert.deepEqual(x.calls,['flush'])
 const y=transportDuringWalk({liveError:false,lookup:()=>walk})
 y.finish();y.f.execution.latestTerminal={...walk,id:'foreign'}
 assert.equal(await y.tick(31000),false)
 assert.deepEqual(y.calls,[])
})

test('an early disarm cannot be reused without the live error and adjacent turn/end', async()=>{
 for(const options of [{early:true,liveError:false},{early:true,intervene:true},{early:true,partial:true}]){
  const x=transportDuringWalk(options)
  x.finish()
  assert.equal(await x.tick(31000),false)
  assert.deepEqual(x.calls,[])
 }
})
