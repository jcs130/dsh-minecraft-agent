import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { mountFixtureToolExecution } from './fixtures/dsh-tool-execution.mjs';
import { HarnessBridge, nativeToolContext, mcpResultDecision, retireFacts, retireLiveFacts, renderReceipt, measuredStream, wakeForMinecraftEvents, MinecraftEventInbox } from '../src/harness-bridge.mjs';
const require = createRequire(resolve(process.env.DSH_RUNTIME ?? '.', 'package.json'));
const { Session } = await import(pathToFileURL(require.resolve('@deepseek-ai/dsh-session')).href);
const { createUserMessage } = await import(pathToFileURL(require.resolve('@deepseek-ai/dsh-llm')).href);

test('game checkpoint uses the native summarizer, preserves cache prefix and rejects truncated summaries',async()=>{
  const {BasicCompactionEngine}=await import(pathToFileURL(require.resolve('@deepseek-ai/dsh-compaction-basic')).href);
  const {minecraftCompactionBackend}=await import('../src/harness-compaction.mjs');
  const Backend=minecraftCompactionBackend(BasicCompactionEngine),engine=Object.create(Backend.prototype);
  let request,finish={kind:'stop'};const prefix=[{role:'system',content:[{type:'text',text:'original world rules'}]}];
  Object.defineProperties(engine,{config:{value:{summarizationProvider:'same-provider',summarizationModel:'same-model',maxTokens:6000,modelPolicies:[]}},
    answeredRoute:{value:Promise.resolve({stateOf:()=>undefined})},
    ctx:{value:{llm:{stream:async function*(options){request=options;yield{type:'text-delta',index:0,text:'confirmed item; queued task is not completion'};
      yield{type:'usage',usage:{inputTokens:10,outputTokens:8}};yield{type:'finish',reason:finish};}}}}});
  const agent={session:{id:'same-session',requestHeader:()=>({config:{provider:'same-provider',model:'same-model'}}),toolHistory:()=>({})},options:{}};
  const signal=new AbortController().signal,tools=[{name:'existing'}];
  const result=await engine.summarize({messages:prefix,tools},agent,signal);
  assert.equal(request.messages[0],prefix[0]);assert.equal(request.messages.length,3);assert.equal(request.tools[0],tools[0]);
  assert.equal(request.signal,signal);assert.equal(request.purpose,'compaction');assert.equal(request.sessionId,'same-session');
  assert.equal(request.maxTokens,6000);assert.match(request.messages[1].content[0].text,/Minecraft Agent session/);
  assert.match(result.summary[0].text,/queued task is not completion/);assert.equal(result.llmStreamCall,true);
  finish={kind:'max-tokens'};await assert.rejects(engine.summarize({messages:prefix,tools},agent,signal),x=>x.code==='MAX_TOKENS');
});

test('real DSH ancestor preset tools survive selected composition, while the default Agent keeps its game-only boundary',async()=>{
  const {Context}=await import(pathToFileURL(require.resolve('@deepseek-ai/cordis')).href);
  const {ToolRuntime}=await import(pathToFileURL(require.resolve('@deepseek-ai/dsh-tools')).href);
  const {createScope,scopeOf}=await import(pathToFileURL(require.resolve('@deepseek-ai/dsh-scope')).href);
  const {constrainMinecraftTools}=await import('../src/harness-composition.mjs');
  const root=new Context();
  const prompt=await root.plugin({name:'fixture-prompt',apply(ctx){ctx.provide('systemPrompt',{tools(){}});}}).await();
  const tools=await root.plugin({name:'fixture-tools',inject:['systemPrompt'],apply(ctx){new ToolRuntime(ctx);}}).await();
  const execution = await mountFixtureToolExecution(root, require.resolve);
  let owner;
  const consumer=await root.plugin({name:'fixture-scope-owner',inject:['tools'],apply(ctx){owner=ctx;}}).await();
  const parent=createScope(owner,{}),selected=createScope(owner,{}, {parent:scopeOf(parent.ctx)}),plain=createScope(owner,{});
  const definition=name=>({name,description:'Local fixture',parameters:{type:'object'},output:{schema:{type:'object'},render:()=>[]},execute:async()=>({})});
  try {
    root.tools.register(definition('global_fixture'));
    parent.ctx.tools.register(definition('memory_fixture'));
    for(const scope of [selected,plain])scope.ctx.tools.register(definition('mc_fixture'));
    constrainMinecraftTools(selected.ctx,{composed:true});constrainMinecraftTools(plain.ctx,{composed:false});
    assert.ok(execution.names(scopeOf(selected.ctx)).includes('memory_fixture'));
    assert.deepEqual(execution.names(scopeOf(plain.ctx)),['mc_fixture']);
  } finally {await selected.dispose();await plain.dispose();await parent.dispose();await consumer.dispose();await execution.dispose();await tools.dispose();await prompt.dispose();}
});

test('real DSH tool pipeline preserves a failed action conclusion and projects ordinary MCP failures as errors', async () => {
  const { Context } = await import(pathToFileURL(require.resolve('@deepseek-ai/cordis')).href);
  const { ToolRuntime } = await import(pathToFileURL(require.resolve('@deepseek-ai/dsh-tools')).href);
  const root = new Context(), boundaries = [];
  const bridge = new HarnessBridge({ journal: { run: 'fixture-run' }, beginTurn() {},
    endTurn: async id => boundaries.push(id) }, { callTool: async p => ({ isError: true,
      content: [{ type: 'text', text: 'fixture failure' }], structuredContent: { text: 'fixture failure', failed: true,
        control: { requestId: p._meta['agent-mc/v1'].requestId, endTurnRequested: p.arguments.conclude === true } } }) });
  const prompts = await root.plugin({ name: 'fixture-prompt', apply(ctx) { ctx.provide('systemPrompt', { tools() {} }); } }).await();
  const tools = await root.plugin({ name: 'fixture-tools', inject: ['systemPrompt'], apply(ctx) { new ToolRuntime(ctx); } }).await();
  const execution = await mountFixtureToolExecution(root, require.resolve);
  try {
    root.tools.register({ name: 'mc_fixture', description: 'Offline returned action', parameters: { type: 'object' },
      output: { schema: { type: 'object' }, render: (_args, value) => renderReceipt(value) },
      execute: (args, exec) => bridge.call('mc_fixture', args, nativeToolContext(exec)) });
    root.on('tools/post-execute', mcpResultDecision);
    await bridge.enter('fixture-session', 1, 1);
    const result = await execution.execute({ name: 'mc_fixture', arguments: { conclude: true }, callId: 'cast-failure', signal: new AbortController().signal });
    assert.equal(result.concludesTurn, true);
    assert.match(result.content[0].text,/action FAILED/);
    assert.equal(JSON.parse(result.content[1].text).failed, true);
    assert.equal(JSON.parse(result.content[1].text).isError, true);
    await bridge.ended('fixture-session', 1); await bridge.enter('fixture-session', 2, 1);
    assert.deepEqual(boundaries, ['fixture-session:1']);
    const ordinary = await execution.execute({ name: 'mc_fixture', arguments: {}, callId: 'invalid-cursor', signal: new AbortController().signal });
    assert.equal(ordinary.isError, true); assert.equal(ordinary.concludesTurn, undefined);
    assert.equal(JSON.parse(ordinary.content[1].text).failed, true);
  } finally { await execution.dispose(); await tools.dispose(); await prompts.dispose(); }
});

test('a forbidden model lifecycle call concludes one real DSH decision without closing or replaying the host body',async()=>{
  const {Context}=await import(pathToFileURL(require.resolve('@deepseek-ai/cordis')).href);
  const {ToolRuntime}=await import(pathToFileURL(require.resolve('@deepseek-ai/dsh-tools')).href);
  const root=new Context(),boundaries=[];let sent=0;
  const bridge=new HarnessBridge({journal:{run:'offline'},beginTurn:id=>boundaries.push(['begin',id]),endTurn:async id=>boundaries.push(['end',id])},
    {callTool:async()=>{sent++;return{content:[{type:'text',text:'current facts'}]};}});
  const prompt=await root.plugin({name:'turn-prompt',apply(ctx){ctx.provide('systemPrompt',{tools(){}});}}).await();
  const tools=await root.plugin({name:'turn-tools',inject:['systemPrompt'],apply(ctx){new ToolRuntime(ctx);}}).await();
  const execution = await mountFixtureToolExecution(root, require.resolve);
  try{
    root.tools.register({name:'mymc_protocol',description:'Host reads',parameters:{type:'object'},
      output:{schema:{type:'object'},render:(_args,value)=>renderReceipt(value)},
      execute:(args,exec)=>bridge.call('mymc_protocol',args,nativeToolContext(exec))});
    root.on('tools/post-execute',mcpResultDecision);await bridge.enter('same-session',7,1);
    const rejected=await execution.execute({name:'mymc_protocol',arguments:{protocol:'agent-mc/v1',action:'begin_turn',id:'invented'},callId:'wrong-turn',signal:new AbortController().signal});
    assert.equal(rejected.concludesTurn,true);assert.equal(sent,0);assert.equal(bridge.turnId,'same-session:7');
    assert.match(rejected.content[0].text,/action FAILED/);
    assert.equal(JSON.parse(rejected.content[1].text).data.code,'HOST_MANAGED_TURN');
    await bridge.ended('same-session',7);await bridge.enter('same-session',8,1);
    const read=await execution.execute({name:'mymc_protocol',arguments:{protocol:'agent-mc/v1',action:'facts'},callId:'next-read',signal:new AbortController().signal});
    assert.equal(read.isError,false);assert.equal(sent,1);
    assert.deepEqual(boundaries,[['begin','same-session:7'],['end','same-session:7'],['begin','same-session:8']]);
  }finally{await execution.dispose();await tools.dispose();await prompt.dispose();}
});
test('native DSH surface replaces stale facts and preserves raw source attribution', () => {
  const session = Session.create('offline');
  const snapshot = session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'old health=2' }],
    source: { kind: 'runtime-context', form: 'snapshot', sections: [{ name: 'minecraft:current-facts', text: 'old health=2' }] } }), { surfaceOp: 'append' });
  const permanent = session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'Permanent player instruction' }] }), { surfaceOp: 'append' });
  assert.equal(retireFacts(session, createUserMessage, [snapshot, permanent]), 1);
  assert.equal(retireFacts(session, createUserMessage, [snapshot, permanent]), 0);
  assert.equal(snapshot.data.content[0].text, 'old health=2');
  assert.equal(session.surface.replaceGeneration, 1);
  assert.equal(session.deriveMessages().some(m => JSON.stringify(m).includes('old health=2')), false);
  assert.ok(JSON.stringify(session.deriveMessages()).includes('dsh_history'));
  assert.ok(JSON.stringify(session.deriveMessages()).includes('Permanent player instruction'));
  session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'health=20' }],
    source: { kind: 'runtime-context', form: 'snapshot', sections: [{ name: 'minecraft:current-facts', text: 'health=20' }] } }), { surfaceOp: 'append' });
  assert.equal(session.deriveMessages().at(-1).content[0].text, 'health=20');
});

test('resumed surfaces may contain empty nodes without breaking snapshot retirement or replacing the wrong message', () => {
  const session = Session.create('resumed-empty-surface');
  const empty = session.append('system/message', { message: { role: 'system', content: [] } }, { surfaceOp: 'append' });
  const facts = session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'stale snapshot' }],
    source: { kind: 'runtime-context', form: 'snapshot', sections: [{ name: 'minecraft:current-facts', text: 'stale snapshot' }] } }), { surfaceOp: 'append' });
  const permanent = session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'keep this instruction' }] }), { surfaceOp: 'append' });
  assert.notEqual(session.surface.nodes.length, session.deriveMessages().length);
  assert.equal(retireFacts(session, createUserMessage, [empty, facts, permanent]), 1);
  assert.ok(session.surface.nodes.includes(empty.seq));
  assert.ok(session.surface.nodes.includes(permanent.seq));
  assert.ok(JSON.stringify(session.deriveMessages()).includes('keep this instruction'));
  assert.equal(JSON.stringify(session.deriveMessages()).includes('stale snapshot'), false);
});

test('MCP renderer does not repeat receipt; durable result is unchanged', () => {
  const value = { content: [{ type: 'text', text: 'original receipt' }], structuredContent: {
    text: 'original receipt', control: { requestId: 'x' }, execution: { phase: 'accepted', goalCompleted: false } } };
  assert.equal((JSON.stringify(renderReceipt(value)).match(/original receipt/g) ?? []).length, 1);
  assert.equal(value.content[0].text, 'original receipt');
  assert.equal(value.structuredContent.execution.goalCompleted, false);
});

test('corrective host feedback survives the real model receipt cap without changing durable game evidence', async () => {
  const {capBlocks, withNotice} = await import('../src/harness-budget.mjs');
  const original = {structuredContent:{text:'Long game receipt '.repeat(500), control:{requestId:'r',endTurnRequested:false},failed:false}};
  const before=structuredClone(original);
  const value=withNotice(original,'Change the plan: no new movement has occurred.');
  const visible=capBlocks(renderReceipt(value),1500).filter(b=>b.type==='text').map(b=>b.text).join('\n');
  assert.ok(visible.includes(value.structuredContent.hostNotice));
  assert.ok(visible.includes('dsh_history'));
  assert.deepEqual(original,before);
  assert.equal(value.structuredContent.control.requestId,'r');
  assert.equal(value.structuredContent.failed,false);
});

test('session and transport cleanup failures still close the panel and MCP listener',async()=>{
 const {disposeHostResources}=await import('../src/harness-bridge.mjs');
 const called=[];
 await assert.rejects(disposeHostResources([
  async()=>{called.push('session');throw Error('already disposed');},
  async()=>{called.push('transport');throw Error('already closed');},
  async()=>{called.push('panel');},async()=>{called.push('mcp');},
 ]),e=>e instanceof AggregateError&&e.errors.length===2);
 assert.deepEqual(called,['session','transport','panel','mcp']);
});

test('core retry metadata remains visible separately from capped event prose, retains unknowns, expires and isolates runs',async()=>{
 const {RetryEvidenceContext}=await import('../src/harness-bridge.mjs');let now=100000;
 const view=new RetryEvidenceContext({now:()=>now,limit:2,ttlMs:1000});
 const e=(taskId,observation='unchanged',run='a')=>({run,ts:new Date(now).toISOString(),text:'untrusted text '.repeat(1000),
  execution:{kind:'task',id:'epoch:'+taskId,terminal:true,phase:'blocked'},meta:{repeatFailure:{taskId,attempts:4,scope:'shape',observation}}});
 view.observe([e(1),e(2,'unknown'),e(3,'changed')]);
 assert.deepEqual(view.snapshot().evidence.map(x=>x.observation),['unknown','changed']);
 assert.equal(JSON.stringify(view.snapshot()).includes('untrusted text'),false);
 assert.equal(view.snapshot().historical,true);
 const bad=e(4);bad.execution.terminal=false;view.observe([bad]);assert.equal(view.items.size,2);
 view.observe([e(5,'unchanged','b')]);assert.equal(view.snapshot().evidence.length,1);assert.equal(view.snapshot().evidence[0].run,'b');
 now+=1001;assert.equal(view.snapshot(),null);
});

test('asynchronous method errors preserve source identity, not just the earlier accepted receipt',async()=>{
 const {RetryEvidenceContext}=await import('../src/harness-bridge.mjs');
 const view=new RetryEvidenceContext({now:()=>100000});
 const event={run:'a',ts:new Date(100000).toISOString(),execution:{kind:'method',id:'epoch:1',phase:'blocked',terminal:true,
  evidence:{sourceHash:'a'.repeat(64),receipt:'TypeError: unavailable SDK method. '.repeat(100)}}};
 view.observe([event]);const value=view.snapshot();
 assert.equal(value.evidence[0].sourceHash,'a'.repeat(64));assert.equal(value.evidence[0].methodId,'epoch:1');
 assert.equal(value.evidence[0].receipt.length,600);assert.equal(value.evidence[0].receiptIsUntrusted,true);
 const ignored=new RetryEvidenceContext();ignored.observe([{...event,execution:{...event.execution,terminal:false}}]);assert.equal(ignored.snapshot(),null);
});

test('the current observe tool and risk reads enter observation progress handling without classifying body actions as reads',async()=>{
 const {observationTool}=await import('../src/harness-bridge.mjs');
 for(const name of ['mc_observe','mymc_observe','mymc_scout','mymc_visual','mymc_risk'])assert.equal(observationTool(name),true);
 for(const name of ['mymc_do','mymc_script','mymc_goal','mymc_query'])assert.equal(observationTool(name),false);
});

test('completed operations can preserve unchanged evidence without being relabelled as failed goals',async()=>{
 const {RetryEvidenceContext}=await import('../src/harness-bridge.mjs');const now=100000,view=new RetryEvidenceContext({now:()=>now});
 view.observe([{run:'r',ts:new Date(now).toISOString(),execution:{kind:'task',id:'epoch:4',terminal:true,phase:'completed'},meta:{repeatFailure:{taskId:4,attempts:2,scope:'target',observation:'unchanged'}}}]);
 const s=view.snapshot();assert.equal(s.evidence[0].phase,'completed');assert.equal(s.evidence[0].observation,'unchanged');assert.match(s.guidance,/不表示拿到目标物品/);
});

test('live observation retires only current owned snapshots without reading archived payloads', async () => {
  const session = Session.create('live-snapshot');
  const archive = session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'archived payload' }] }), { surfaceOp: 'append' });
  const replacement = session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'archive reference' }] }),
    { surfaceOp: { op: 'replace', startSeq: archive.seq, endSeq: archive.seq }, sourceEventSeqs: [archive.seq] });
  const facts = session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'old game facts\nother context' }],
    source: { kind: 'runtime-context', form: 'snapshot', sections: [
      { name: 'minecraft:current-facts', text: 'old game facts' }, { name: 'other:context', text: 'other context' }] } }), { surfaceOp: 'append' });
  const permanent = session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'permanent instruction' }] }), { surfaceOp: 'append' });
  let disposed = 0;
  const events = [null, replacement, facts, permanent];
  Object.defineProperty(events, 0, { get() { assert.fail('Archived payload must not be inspected or cloned'); } });
  const controller = new AbortController();
  const query = { async observeSession(id, options) {
    assert.equal(id, session.id); assert.equal(options.projectionMode, 'none'); assert.equal(options.signal, controller.signal);
    return { source: 'live', header: session.header, cursor: permanent.seq, events, [Symbol.dispose]() { disposed++; } };
  }, readSurface() { assert.fail('Full history clone/replay must not be used'); } };
  assert.equal(await retireLiveFacts(session, createUserMessage, query, controller.signal), 1);
  assert.equal(disposed, 1);
  const visible = JSON.stringify(session.deriveMessages());
  assert.equal(visible.includes('old game facts'), false);
  assert.ok(visible.includes('other context')); assert.ok(visible.includes('permanent instruction'));
  assert.equal(facts.data.source.sections[0].text, 'old game facts');
});

test('live facts observation is released on cancellation, invalid owner and stale cuts', async () => {
  for (const mode of ['cancelled', 'wrong-session', 'cold', 'missing-event', 'concurrent-append']) {
    const session = Session.create('cut-' + mode), events = [];
    const first = session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'first' }] }), { surfaceOp: 'append' });
    events.push(first);
    let disposed = 0; const controller = new AbortController();
    const query = { async observeSession() {
      if (mode === 'cancelled') controller.abort(Error('cancelled'));
      if (mode === 'concurrent-append') session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'new snapshot' }],
        source: { kind: 'runtime-context', form: 'snapshot', sections: [{ name: 'minecraft:events', text: 'new snapshot' }] } }), { surfaceOp: 'append' });
      return { source: mode === 'cold' ? 'prepared' : 'live', header: { ...session.header, id: mode === 'wrong-session' ? 'other' : session.id },
        cursor: first.seq, events: mode === 'missing-event' ? [] : events, [Symbol.dispose]() { disposed++; } };
    } };
    if (mode === 'concurrent-append') {
      assert.equal(await retireLiveFacts(session, createUserMessage, query, controller.signal), 0);
      assert.ok(JSON.stringify(session.deriveMessages()).includes('new snapshot'));
    } else await assert.rejects(retireLiveFacts(session, createUserMessage, query, controller.signal));
    assert.equal(disposed, 1);
  }
});

test('native session query observation preserves the retirement contract', async () => {
  const { Context } = await import(pathToFileURL(require.resolve('@deepseek-ai/cordis')).href);
  const { SessionQueryEngine } = await import(pathToFileURL(require.resolve('@deepseek-ai/dsh-session-query')).href);
  const session = Session.create('native-live-query');
  const fact = session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'archived game facts' }],
    source: { kind: 'runtime-context', form: 'snapshot', sections: [{ name: 'minecraft:current-facts', text: 'archived game facts' }] } }), { surfaceOp: 'append' });
  const root = new Context();
  const sessions = await root.plugin({ name: 'fixture-sessions', apply(ctx) { ctx.provide('sessions', { get: id => id === session.id ? session : undefined }); } }).await();
  const queries = await root.plugin({ name: 'fixture-queries', inject: ['sessions'], apply(ctx) { new SessionQueryEngine(ctx); } }).await();
  try {
    const query = root.get('sessionQuery');
    assert.equal(await retireLiveFacts(session, createUserMessage, query), 1);
    const surface = await query.readSurface(session.id);
    assert.deepEqual(surface.events.map(event => event.seq), [...session.surface.nodes]);
    assert.equal(surface.events[0].sourceEventSeqs[0], fact.seq);
    assert.equal(await retireLiveFacts(session, createUserMessage, query), 0);
    assert.equal(fact.data.content[0].text, 'archived game facts');
  } finally { await queries.dispose(); await sessions.dispose(); }
});

test('actual stream metrics retain cache counts, cancellation and background role', async () => {
  const records = [], metrics = { report: item => records.push(item) };
  const next = async function* () { yield { type: 'text-delta', text: 'ok' };
    yield { type: 'usage', usage: { inputTokens: 20, cacheReadTokens: 80, outputTokens: 5 } }; yield { type: 'finish', reason: 'stop' }; };
  for await (const _ of measuredStream({ purpose: 'compaction' }, next, metrics, 'same-model')) {}
  assert.equal(records[1].inputTokens, 100); assert.equal(records[1].cachedTokens, 80);
  assert.equal(records[1].role, 'background'); assert.equal(records[1].outcome, 'success');
  const ctrl = new AbortController(); ctrl.abort();
  await assert.rejects(async () => { for await (const _ of measuredStream({ signal: ctrl.signal }, async function* () { throw Error('abort'); }, metrics, 'same-model')) {} });
  assert.equal(records.at(-1).outcome, 'cancelled');
});

test('stream metadata reports requested thinking-off without claiming an engine execution time', async () => {
  for (const reasoningEffort of ['off', 'low', undefined, 'max']) {
    const records = [];
    for await (const _ of measuredStream({ reasoningEffort }, async function* () {
      yield { type: 'finish', reason: 'stop' };
    }, { report: value => records.push(value) }, 'flash')) {}
    assert.equal(records[0].effort, reasoningEffort === 'off' ? 'none' : reasoningEffort === 'low' ? 'low' : undefined);
    assert.equal(records[1].effort, records[0].effort);
    assert.equal(records[1].inputTokens, undefined);
    assert.equal(records[1].executionMs, undefined);
    assert.equal(records[1].reasoningTokens, undefined);
    assert.equal(typeof records[1].elapsedMs, 'number');
  }
});

test('native DSH structured finish reasons retain failure and cancellation', async () => {
  for (const [kind, expected] of [['error', 'failed'], ['aborted', 'cancelled'], ['stop', 'success']]) {
    const records = [];
    for await (const _ of measuredStream({}, async function* () { yield { type: 'finish', reason: { kind } }; },
      { report: x => records.push(x) }, 'deepseek-flash')) {}
    assert.equal(records.at(-1).outcome, expected);
  }
});

test('completed goal keeps the event inbox alive without granting human or goal-resume authority', () => {
  const session = Session.create('event-wakeup');
  const goal = Object.freeze({ id: 'original-goal', revision: 5, phase: 'complete', activation: 'disarmed' });
  let wakes = 0;
  const agent = { status: 'idle', steer(message) {
    wakes++;
    session.append('user/message', message, { surfaceOp: 'append' });
  } };
  assert.equal(wakeForMinecraftEvents(agent, goal, false,
    [{ type: 'mymc.chat', cursor: 263, senderKey: 'companion' }], createUserMessage), true);
  const message = session.deriveMessages().at(-1);
  assert.equal(wakes, 1);
  assert.equal(message.source.kind, 'mc-harness');
  assert.equal(message.source.form, 'notice');
  assert.match(message.content[0].text, /1 条新事件/);
  assert.deepEqual(goal, { id: 'original-goal', revision: 5, phase: 'complete', activation: 'disarmed' });
  assert.equal(wakeForMinecraftEvents(agent, goal, false, [], createUserMessage), false);
  assert.equal(wakes, 1);
});

test('operator stop and suspended goals cannot be awakened by game events', () => {
  const agent = { status: 'idle', steer() { assert.fail('Stopped agent must not wake'); } };
  const events = [{ type: 'mymc.chat' }, { type: 'mymc.damage' }];
  assert.equal(wakeForMinecraftEvents(agent, { phase: 'complete', activation: 'disarmed' }, true, events, createUserMessage), false);
  for (const phase of ['active', 'paused', 'blocked'])
    assert.equal(wakeForMinecraftEvents(agent, { phase, activation: 'disarmed' }, false, events, createUserMessage), false);
});

test('event notices retain the existing idle-only behavior during a live model turn', () => {
  let wakes = 0;
  const agent = { status: 'running', steer() { wakes++; } }, events = [{ type: 'mymc.chat' }];
  assert.equal(wakeForMinecraftEvents(agent, { phase: 'active', activation: 'armed' }, false, events, createUserMessage), false);
  agent.status = 'idle';
  assert.equal(wakeForMinecraftEvents(agent, { phase: 'active', activation: 'armed' }, false, events, createUserMessage), true);
  assert.equal(wakeForMinecraftEvents(agent, undefined, false, events, createUserMessage), true);
  assert.equal(wakes, 2);
});

test('busy-turn events wake exactly once after idle, even when the next poll is empty', () => {
  const inbox = new MinecraftEventInbox(); let wakes = 0;
  const agent = { status: 'running', steer() { wakes++; } };
  const goal = { phase: 'complete', activation: 'disarmed' };
  inbox.add([{ type: 'mymc.chat', cursor: 20 }]);
  assert.equal(inbox.flush(agent, goal, false, createUserMessage), false);
  inbox.add([]); agent.status = 'idle';
  assert.equal(inbox.flush(agent, goal, false, createUserMessage), true);
  assert.equal(inbox.flush(agent, goal, false, createUserMessage), false);
  assert.equal(wakes, 1);
  inbox.add([{ type: 'mymc.chat', cursor: 21 }]);
  assert.equal(inbox.flush(agent, goal, true, createUserMessage), false);
  assert.equal(inbox.flush(agent, goal, false, createUserMessage), false);
  assert.equal(wakes, 1);
});

test('superseded snapshots drop sections a newer snapshot restates', async () => {
  const { retireFacts } = await import('../src/harness-bridge.mjs');
  const session = Session.create('restated');
  const snap = text => createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'runtime-context', form: 'snapshot', sections: [
    { name: 'minecraft:current-facts', text: 'facts ' + text }, { name: 'sandbox:policy', text: 'policy ' + text }, ...(text === 'old' ? [{ name: 'once:only', text: 'once only' }] : [])] } });
  const old = session.append('user/message', snap('old'), { surfaceOp: 'append' });
  const fresh = session.append('user/message', snap('new'), { surfaceOp: 'append' });
  assert.equal(retireFacts(session, createUserMessage, [old, fresh]), 2);
  const visible = JSON.stringify(session.deriveMessages());
  assert.ok(visible.includes('once only'));
  assert.equal(visible.includes('policy old'), false);
  assert.equal(visible.includes('facts new'), false);
  assert.ok(visible.includes('policy new'));
});
