import assert from 'node:assert/strict'
import { test } from 'node:test'
import { channel } from 'node:diagnostics_channel'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { apply, PROVIDER } from '@jcs130/dsh-minecraft-agent/qwen-local'
import { reuseMinecraftGuidance as project } from '../src/qwen-guidance.mjs'

const text = text => [{type:'text',text}]
const rule = 'Keep the continuous goal, reconcile any original pending action first. '.repeat(3)
const head = 'Current runtime context. This snapshot supersedes earlier runtime-context snapshots.\n\n'
function snapshot(n, {goalId='g',run='r',stepRule=rule,extra={},policy='cold',factKind='patch',receipt='pending'}={}) {
  const sections = Object.entries({
    autonomy: {mode:'continuous',goalId,waiting:n===2,guidance:stepRule},
    'fact-updates': {schema:'agent-mc/fact-update/v1',kind:factKind,revision:n,position:[n,67,-434]},
    events: {run,nextCursor:n,events:[{id:n,at:7000+n,text:'follow?'}]},
    'retry-evidence': {evidence:[{id:'req-'+n,receipt,guidance:rule}],guidance:rule,...extra},
    'host-policy': {policy,guidance:rule},
    'plan-review': {protocol:'agent-mc-plan-review/v1',motionReview:{guidance:rule,loopObserved:n>2},guidance:rule},
  }).map(([name,x])=>({name:'minecraft:'+name,text:JSON.stringify(x)}))
  return createUserMessage({content:text(head+sections.map(x=>x.text).join('\n\n')),source:{kind:'runtime-context',form:'snapshot',sections}})
}
const render = m=>m.content[0].text
const fields = m=>render(m).slice(head.length).split('\n\n').map(s=>JSON.parse(s))

test('wire savings preserve every dynamic field, tool result, safety policy and exact prefix',()=>{
  const first=snapshot(1), current=snapshot(2,{policy:'denied',receipt:'unknown'})
  const op={role:'tool',content:text(rule)},messages=[first,op,current]
  const orig=JSON.stringify(messages)
  const out=project(messages)
  assert.equal(out[0],first)
  assert.equal(out[1],op)
  assert.ok(render(out[2]).length<render(current).length)
  const compact=fields(out[2]), expected=fields(current)
  assert.equal(compact[3].evidence[0].guidance,rule)
  assert.deepEqual(compact[4],expected[4])
  for(const item of [compact[0],compact[3],compact[5],compact[5].motionReview]){
    assert.match(item.guidance,/完整规则/)
    item.guidance=rule
  }
  assert.deepEqual(compact,expected)
  assert.deepEqual(project([...messages,snapshot(3)]).slice(0,3),out)
  assert.equal(JSON.stringify(messages),orig)
})
test('never borrow from a hidden, stale, unadmitted or malformed frame',()=>{
  const a=snapshot(1),b=snapshot(2)
  for(const barrier of [
    createUserMessage({content:text(render(a))}),
    {role:'user',source:{kind:'compact-checkpoint'}},
    {...a,content:text('modified')},
    {...a,source:{...a.source,sections:[...a.source.sections,a.source.sections[0]]}},
    {...a,content:[...a.content,{type:'image'}]},
    {...a,source:{kind:'runtime-context'}},
    snapshot(2,{run:'other'}),snapshot(2,{goalId:'other'})
  ]) assert.equal(project([a,barrier,b])[2],b)
  const reset=snapshot(3,{factKind:'snapshot'})
  assert.equal(project([a,reset])[1],reset)
  assert.equal(project([b])[0],b)
  assert.equal(project([1,2,3,4,5].map(n=>snapshot(n))).map(render)[4],render(snapshot(5)))
})
test('new rules and reintroduced optional fields are always printed in full',()=>{
  const changed=rule+' pause now'
  const opts={extra:{eventWaitGuidance:rule}}
  const projected=project([snapshot(1,opts),snapshot(2,opts),snapshot(3),snapshot(4,{...opts,stepRule:changed})])
  assert.notEqual(fields(projected[1])[3].eventWaitGuidance,rule)
  assert.equal(fields(projected[3])[3].eventWaitGuidance,rule)
  assert.equal(fields(projected[3])[0].guidance,changed)
})
test('packaged Qwen only projects opted-in native snapshots, including on retries',async t=>{
  const counts=[], stats=channel('dsh.minecraft.qwen.guidance'), collect=x=>counts.push(x)
  stats.subscribe(collect)
  t.after(()=>stats.unsubscribe(collect))
  let adapter
  const bodies=[]
  t.mock.method(globalThis,'fetch',async (_url,options)=>{
    bodies.push(JSON.parse(options.body))
    return new Response('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n')
  })
  const model='fixture'
  const messages=[snapshot(1),snapshot(2)]
  for(const opt of [undefined,true,true,false]){
    apply({logger:{info(){}},llm:{registerAdapter(_r,a){adapter=a}}},{models:[{id:model}],reuseMinecraftGuidance:opt})
    await Array.fromAsync(adapter.stream({provider:PROVIDER,model,messages}))
  }
  assert.deepEqual(bodies[0],bodies[3])
  assert.deepEqual(bodies[1],bodies[2])
  assert.equal(counts.length,2)
  assert.deepEqual(counts[0],{frames:2,shortened:1,savedChars:bodies[0].messages[1].content.length-bodies[1].messages[1].content.length})
  assert.deepEqual(bodies[0].messages.map(m=>m.content),messages.map(render))
  assert.deepEqual(bodies[1].messages.map(m=>m.content),project(messages).map(render))
  assert.ok(bodies[1].messages[1].content.length<bodies[0].messages[1].content.length)
})

test('only identical method instructions can be referenced, never the methods, receipts or storage state',()=>{
 const input=(n,version='v1')=>{
   const msg=snapshot(n)
   const sections=[...msg.source.sections,{name:'minecraft:method-progress',text:JSON.stringify({
     protocol:'dsh-mc-method-progress/'+version,guidance:rule,storageError:n===3,pending:[{id:'original-'+n,result:'unknown'}]
   })}]
   return {...msg,source:{...msg.source,sections},content:text(head+sections.map(s=>s.text).join('\n\n'))}
 }
 const source=[input(1),input(2),input(3),input(4,'next'),input(5)]
 const pre=structuredClone(source)
 const values=project(source).map(msg=>JSON.parse(msg.content[0].text.split('\n\n').at(-1)))
 assert.deepEqual(values.map(x=>x.guidance===rule),[true,false,false,true,true])
 assert.deepEqual(values.map(x=>x.pending[0].id),[1,2,3,4,5].map(n=>'original-'+n))
 assert.equal(values[2].storageError,true)
 assert.deepEqual(source,pre)
})

test('tool-registry changes carry no user text, preserve current schemas and do not reset repeated decision rules',async t=>{
  const delta={role:'developer',source:{kind:'tool-registry'},content:[
    {type:'tool-removal',toolName:'mc_do'},{type:'tool-addition',toolName:'mc_risk'}]}
  const input=(n,protocol='agent-mc-decision-review/v1')=>{
    const x=snapshot(n)
    const sections=[...x.source.sections,{name:'minecraft:decision-review',text:JSON.stringify({
      protocol,guidance:rule,reviewNeeded:n>1,goalVerified:false,executionRevision:n,responseHash:'r'+n})}]
    return {...x,source:{...x.source,sections},content:text(head+sections.map(z=>z.text).join('\n\n'))}
  }
  const original=[input(1),delta,input(2)]
  const hist=structuredClone(original)
  const out=project(hist)
  const part=fields(out[2]).at(-1)
  assert.match(part.guidance,/完整规则/);part.guidance=rule
  assert.deepEqual(part,fields(hist.at(-1)).at(-1))
  assert.deepEqual(hist,original)
  assert.equal(project([input(1),delta,input(2,'v2')]).map(fieldsIfUser).at(-1).at(-1).guidance,rule)
  function fieldsIfUser(m){return m.role==='user'?fields(m):null}
  const update={...delta,content:[...delta.content,{type:'text',text:'stop now'}]}
  assert.equal(project([hist[0],update,hist[2]])[2],hist[2])
  let adapter,body
  t.mock.method(globalThis,'fetch',async (_url,options)=>{
    body=JSON.parse(options.body)
    return new Response('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n')
  })
  const model='fixture'
  const tools=[{name:'mc_risk',description:'read',parameters:{type:'object',additionalProperties:false}}]
  apply({logger:{info(){}},llm:{registerAdapter(_r,a){adapter=a}}},{models:[{id:model}],reuseMinecraftGuidance:true})
  await Array.fromAsync(adapter.stream({provider:PROVIDER,model,messages:[...hist,update],tools}))
  assert.deepEqual(body.tools.map(t=>t.function),tools)
  assert.deepEqual(body.messages.map(m=>m.content),[render(hist[0]),render(out[2]),'stop now'])
  assert.deepEqual(original,hist)
})

test('optional sampling overrides are forwarded only when configured and reject invalid values', async t => {
  const bodies = []
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    bodies.push(JSON.parse(options.body))
    return new Response('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n')
  })
  let adapter
  const model = 'fixture'
  const messages = [snapshot(1)]
  apply({ logger: { info() {} }, llm: { registerAdapter(_r, a) { adapter = a } } }, { models: [{ id: model }] })
  await Array.fromAsync(adapter.stream({ provider: PROVIDER, model, messages }))
  for (const key of ['presence_penalty', 'frequency_penalty', 'repetition_penalty', 'penalty_last_n']) {
    assert.equal(Object.hasOwn(bodies[0], key), false)
  }
  apply({ logger: { info() {} }, llm: { registerAdapter(_r, a) { adapter = a } } }, {
    models: [{ id: model }],
    sampling: { presencePenalty: 1.0, frequencyPenalty: 0.2, repetitionPenalty: 1.05, penaltyLastN: 512, temperature: 0.6 },
  })
  await Array.fromAsync(adapter.stream({ provider: PROVIDER, model, messages }))
  assert.equal(bodies[1].presence_penalty, 1.0)
  assert.equal(bodies[1].frequency_penalty, 0.2)
  assert.equal(bodies[1].repetition_penalty, 1.05)
  assert.equal(bodies[1].penalty_last_n, 512)
  assert.equal(bodies[1].temperature, 0.6)
  await Array.fromAsync(adapter.stream({ provider: PROVIDER, model, messages, temperature: 0.9 }))
  assert.equal(bodies[2].temperature, 0.9)
  apply({ logger: { info() {} }, llm: { registerAdapter(_r, a) { adapter = a } } }, {
    models: [{ id: model }],
    sampling: { penaltyLastN: 0 },
  })
  await assert.rejects(() => Array.fromAsync(adapter.stream({ provider: PROVIDER, model, messages })), /penaltyLastN/)
})


test('only a refused loopback connection before inference retries once, preserving cancellation', async t=>{
  let adapter,calls=0,fail='ECONNREFUSED',controller;
  t.mock.method(globalThis,'fetch',async()=>{
    calls++;
    if(fail==='HTTP')return new Response('',{status:503});
    if(fail==='ABORT')queueMicrotask(()=>controller.abort());
    if(calls===1||fail==='ALWAYS')throw new TypeError('unavailable',{cause:{code:fail==='ALWAYS'||fail==='ABORT'?'ECONNREFUSED':fail}});
    return new Response('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
  });
  const run=(baseURL='http://127.0.0.1:8080/v1')=>{
    calls=0;controller=new AbortController();
    apply({logger:{info(){}},llm:{registerAdapter(_r,a){adapter=a}}},{baseURL,models:[{id:'fixture'}]});
    return Array.fromAsync(adapter.stream({provider:PROVIDER,model:'fixture',messages:[snapshot(1)],signal:controller.signal}));
  };
  await run(); assert.equal(calls,2);
  await assert.rejects(run('https://fixture.invalid/v1'));assert.equal(calls,1);
  for(fail of ['HTTP','ABORT','ECONNRESET','ALWAYS']){
    await assert.rejects(run());assert.equal(calls,fail==='ALWAYS'?2:1);
  }
});
