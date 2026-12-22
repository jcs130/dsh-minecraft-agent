import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import { setImmediate, setTimeout as delay } from 'node:timers/promises';
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import { Context } from '@deepseek-ai/cordis';
import { SessionStore } from '@deepseek-ai/dsh-session';
import { SessionProjectionRegistry } from '@deepseek-ai/dsh-session-projection';
import { GoalService } from '@deepseek-ai/dsh-goal';
import * as roundDriver from '@deepseek-ai/dsh-goal-round-driver';
import * as systemPrompt from '@deepseek-ai/dsh-system-prompt';
import ToolRuntime from '@deepseek-ai/dsh-tools';
import * as sdk from 'agent-mc-world/client';
import { AutonomousContinuation, AutonomousWake, CoreGoalAdvice, readAutonomyState } from '../src/harness-autonomy.mjs';
import { activateConfiguredGoal, stageFollowup, settleHostGoal } from '../src/harness-goal.mjs';
import { configuredBody } from '../src/harness-composition.mjs';
import { executeNativeToolCall } from '../src/harness-bridge.mjs';
import { createManagedGoalDelivery } from '../src/harness-managed-goals.mjs';

const owner = 'owner';
function fixture(options = {}, core = sdk) {
  const config = { goal: 'Collect wood', autonomy: { mode: 'continuous' }, autonomousWake: true, ...options };
  const goal = { id: 'initial', objective: 'Collect wood', activation: 'armed', phase: 'active',
    revision: 1, roundsStarted: 1, maxGoalRounds: 40 };
  const execution = { run: 'run', generation: 1, phase: 'started', revision: 'a',
    activeCount: 0, detachedCount: 0, pendingCalls: 0, pendingTactics: 0 };
  const sent = [];
  const agent = { id: owner, session: { id: owner, seq: 0 }, status: 'idle',
    inbox: { nextStep: [], nextTurn: [] }, steer: message => sent.push(message) };
  const agents = { get: () => agent, list: () => [agent], roots: () => [agent], isOwnedBy: () => false };
  const frame = { agent, agents, goal, ready: true, execution, nowMs: 0 };
  const continuation = new AutonomousContinuation({ config });
  const advice = new CoreGoalAdvice(core);
  const wake = new AutonomousWake({ config, sessionId: owner, advice, continuation, createMessage: createUserMessage });
  continuation.bind(goal);
  wake.bind(goal);
  const sample = (nowMs, options) => { frame.nowMs = nowMs; advice.sample(frame, options); };
  sample(0);
  return { config, agent, agents, goal, execution, frame, sent, continuation, advice, wake, sample,
    poll(nowMs) { sample(nowMs); return wake.poll(frame); } };
}

function proofFrame() {
  const f = fixture();
  const facts = f.frame.facts = {
    world: {key: 'fixture:land', revision: 3},
    performanceActivity: {mode: 'idle', scopeId: 'body'},
    liveQueue: {running: null, hold: null, waiting: []},
    decisionStability: {identity: ['realm','owner'], route: {worldRevision: 3, generation: 2, risks: []}},
    readiness: {admissionReview: [{slot: 2, revision: 4}]},
    idleWork: {admissionReview: [{slot: 2, revision: 4, reason: 'untrusted details'}]},
  };
  function sample(at) {
    facts.liveQueue.observedAt = facts.performanceActivity.observedAt = facts.readiness.at =
      facts.idleWork.sampledAtMs = at;
    facts.decisionStability.sampledAtMs = at + 5;
    f.sample(at + 5);
  }
  sample(100);
  return {...f, facts, sample};
}

test('the host projects only the SDK-supported held slot, never its reason or an executable goal', () => {
  const {advice, frame, facts, sample} = proofFrame();
  const slots = [{slot: 2, revision: 4}];
  const note = sdk.describeIdleWork?.({sampledAtMs: 100, admissionReview: slots})?.[0];
  const view = advice.snapshot(frame);
  assert.equal(view.reviewNote, note);
  assert.deepEqual(view.admissionReview, note ? slots : undefined);
  assert.doesNotMatch(JSON.stringify(view), /untrusted details/);
  if (note) assert.notEqual(view.activity?.optionId, 'goal');
  delete facts.readiness.admissionReview;
  facts.idleWork = {goal:{slot:2,revision:4,total:3,completed:0}};
  sample(200);
  assert.equal(advice.snapshot(frame).admissionReview, undefined);
  facts.readiness.stationaryArrival = 2;
  sample(300);
  const arrival = sdk.actionStateText?.(facts.liveQueue, {at:300,gates:[],stationaryArrival:2}, 305);
  assert.equal(advice.snapshot(frame).stationaryArrival, arrival?.includes('#2') ? 2 : undefined);
  assert.equal(advice.stats().advanced, 0);
  facts.readiness.stationaryArrival = 1;
  assert.equal(advice.snapshot(frame).stationaryArrival, undefined);
  assert.equal(advice.stats().admitted, 0);
});

test('only a live review can spend a bounded SDK recheck and it must survive final admission', () => {
  const available = !!sdk.describeIdleWork?.({sampledAtMs:0,admissionReview:[{slot:2,revision:4}]})?.length;
  for (const change of [
    f => f.facts.idleWork.admissionReview[0].revision++,
    f => f.facts.readiness.at--,
    f => f.facts.world.key = 'fixture:other',
    f => f.facts.decisionStability.identity[1] = 'another',
    f => f.facts.liveQueue.hold = 'combat',
    f => f.frame.execution.pendingCalls++,
    f => f.goal.activation = 'disarmed',
    f => f.frame.ready = false,
  ]) {
    const f = proofFrame();
    for (const [at, cue] of [[90100,'initial'],[270100,'retry']]) {
      f.sample(at);
      assert.equal(f.advice.takeIdleCue(f.frame), cue);
    }
    f.sample(450100);
    assert.equal(f.wake.poll(f.frame), available);
    if (available) {
      assert.equal(f.wake.stats.lastCue, 'admission');
      assert.doesNotMatch(f.sent[0].content[0].text, /发言|草稿/);
      f.sample(900100);
      assert.equal(f.wake.poll(f.frame), false);
      change(f);
      assert.equal(f.wake.admit(f.sent, () => f.frame), false, String(change));
      assert.equal(f.advice.snapshot(f.frame)?.admissionReview, undefined);
    } else assert.equal(f.sent.length, 0);
  }
});

test('the installed DSH goal driver schedules the only opening round at explicit activation', async () => {
  const f = fixture(), root = new Context(), agents = new Map(), queued = [];
  const services = await root.plugin({ name: 'offline-wake-services', apply(ctx) {
    ctx.provide('agents', { get: id => agents.get(id), list: () => [...agents.values()],
      withoutInitiator: callback => callback(), currentInitiator: () => undefined });
    new SessionStore(ctx);
    new SessionProjectionRegistry(ctx);
  } }).await();
  const goals = await root.plugin(GoalService).await();
  const driver = await root.plugin(roundDriver).await();
  try {
    const agent = f.agent;
    agent.session = root.sessions.create(owner);
    agent.followup = message => { queued.push(message); agent.inbox.nextTurn.push(message); };
    agents.set(agent.id, agent);
    const ports = { goals: root.goals, agent, flush: () => root.sessions.flush(agent.session) };
    const created = await activateConfiguredGoal(f.config, ports);
    f.frame.goal = created;
    f.continuation.bind(created);
    f.wake.bind(created);
    await activateConfiguredGoal(f.config, ports);
    await setImmediate();
    assert.deepEqual(queued.map(m => [m.source.kind, m.source.goalId, m.source.round]), [['goal', created.id, 1]]);
    assert.equal(f.poll(0), false);
    assert.equal(f.poll(90_000), false);
    assert.deepEqual(f.sent, []);
  } finally {
    await driver.dispose(); await goals.dispose(); await services.dispose();
  }
});

test('the public SDK provides one idle cue and one retry on the existing session, without fake game events', () => {
  const f = fixture();
  assert.equal(f.poll(89_999), false);
  assert.equal(f.poll(90_000), true);
  assert.equal(f.advice.snapshot(f.frame).idleCue, 'initial');
  assert.equal(f.wake.poll(f.frame), false, 'presentation context cannot be replayed');
  assert.equal(f.poll(269_999), false);
  assert.equal(f.poll(270_000), true);
  assert.equal(f.poll(900_000), false);
  assert.deepEqual(f.sent.map(m => m.source), ['initial', 'retry'].map(cue => ({
    kind: 'mc-autonomy', form: 'notice', summary: 'Minecraft idle readiness ' + cue,
  })));
  assert.equal(f.wake.stats.sent, 2);
  assert.equal(f.goal.roundsStarted, 1);
  assert.equal(f.goal.revision, 1);
});

test('default off, bounded, missing or different configured objective and missing SDK cannot grant authority', async () => {
  for (const options of [{ autonomousWake: undefined }, { autonomousWake: false }, { autonomousWake: 'true' },
    { autonomy: undefined }, { autonomy: { mode: 'bounded' } }, { goal: '  ' }, { goal: 'another' }]) {
    assert.equal(fixture(options).poll(90_000), false);
  }
  assert.equal(fixture({}, {}).poll(90_000), false);
  for (const phase of ['paused', 'blocked', 'active']) {
    const f = fixture();
    const foreign = { ...f.goal, activation: 'disarmed', phase, objective: 'not the configured goal' };
    assert.equal(await activateConfiguredGoal(f.config, { goals: { get: () => foreign } }), foreign);
    if (phase !== 'active') {
      const settled = { ...foreign, objective: f.goal.objective };
      assert.equal(await activateConfiguredGoal(f.config, { goals: { get: () => settled } }), settled);
    }
  }
});

function activity(now, mode = 'idle', nativePending = false, scopeId = 'level-1') {
  return { decisionStability: { sampledAtMs: now, identity: scopeId, guards: { pending: false, nativePending } },
    performanceActivity: { observedAt: now, scopeId, mode } };
}

for (const kind of ['mineflayer', 'numen', 'maid']) {
  test(kind + ' public SDK native work cancels a claimed idle notice with no host-side execution', async t => {
    if (!sdk.createBodyAdapterWorld) return t.skip('Pre-adapter SDK');
    const f = fixture(), dir = await mkdtemp(join(tmpdir(), 'dsh-native-work-'));
    const identity = { kind, bodyId: kind + '-1', ownerId: owner, generation: 'g1',
      world: { serverId: 'fixture', worldKey: 'test:village', dimension: 'overworld' },
      scope: { realm: 'fixture', account: owner, agent: kind } };
    let workPending = false;
    const adapter = { kind, identity: () => identity, lifecycle: () => 'ready',
      capabilities: () => ({ kind, protocol: sdk.BODY_PROTOCOL, actions: {}, nativeActions: [] }),
      async spawn() {}, async destroy() {}, subscribe: () => () => {},
      async snapshot() { return { sampledAt: new Date().toISOString(), position: {x:1,y:66,z:2},
        lifeState:'alive', food:20, health:20, dimension:'overworld', workPending }; } };
    const body = configuredBody({dataDir:dir}, {adapter, bodyId:identity.bodyId, serverId:'fixture'});
    const runtime = body.create(sdk, {dataDir:body.dataDir, log:sdk.nullLogger(),
      cfg:{...structuredClone(sdk.MINECRAFT_CLIENT_DEFAULTS),enabled:true,host:'fixture.invalid',username:'AdapterQA'}});
    const refresh = async () => {
      await runtime.refreshFacts(AbortSignal.timeout(3000));
      Object.assign(f.frame, readAutonomyState(runtime, body.injected));
      f.frame.nowMs = Date.now();
    };
    try {
      t.mock.timers.enable({ apis:['Date'], now:Date.now() });
      await runtime.connect();
      await refresh();
      if (!f.frame.facts?.decisionStability?.guards || !('nativePending' in f.frame.facts.decisionStability.guards))
        return t.skip('SDK without native work projection');
      assert.equal(f.frame.ready, true);
      assert.equal(f.frame.execution.activeCount, 0);
      f.advice.sample(f.frame);
      t.mock.timers.tick(90_000);
      workPending = true;
      await refresh();
      assert.equal(f.frame.facts.decisionStability.guards.nativePending, true);
      assert.equal(f.frame.facts.performanceActivity.mode, 'busy');
      f.advice.sample(f.frame);
      assert.equal(f.wake.poll(f.frame), false);
      workPending = false;
      await refresh();
      f.advice.sample(f.frame);
      t.mock.timers.tick(90_000);
      await refresh();
      f.advice.sample(f.frame);
      assert.equal(f.wake.poll(f.frame), true);
      workPending = true;
      await refresh();
      assert.equal(f.wake.admit(f.sent, () => f.frame), false);
    } finally {
      await runtime.disconnect();
      await rm(dir,{recursive:true,force:true,maxRetries:5});
    }
  });
}

test('only a standing objective continues on the native driver after a game stage closes', async () => {
  const root = new Context(), agents = new Map();
  const services = await root.plugin({ name:'stage-services', apply(ctx) {
    ctx.provide('agents', {get:id=>agents.get(id),list:()=>[...agents.values()],
      withoutInitiator:fn=>fn(),currentInitiator:()=>undefined});
    new SessionStore(ctx);
    new SessionProjectionRegistry(ctx);
  } }).await();
  const goals = await root.plugin(GoalService).await(), driver = await root.plugin(roundDriver).await();
  try {
    for (const continuous of [true, false]) {
      const id = 'stage-' + continuous, queued = [];
      const agent = {id, status:'idle', session:root.sessions.create(id), inbox:{nextTurn:[],nextStep:[]},
        followup(message){queued.push(message);this.inbox.nextTurn.push(message);} };
      agents.set(id, agent);
      const config = continuous ? {goal:'Live in the village', autonomy:{mode:'continuous'}} : {goal:'Visit the shop'};
      const ports = {agent,goals:root.goals,flush:()=>root.sessions.flush(agent.session)};
      const first = await activateConfiguredGoal(config,ports);
      const continuation = new AutonomousContinuation({config});
      continuation.bind(first);
      await setImmediate();
      agent.status = 'running';
      agent.session.append('user/message',agent.inbox.nextTurn.shift(),{surfaceOp:'append'});
      const goal = root.goals.get(agent);
      const stage = {structuredContent:{meta:{goalClosure:{phase:'closed',semanticGoalVerified:false}}}};
      const state = {before:goal,goal,continuous:continuation.owns(goal)};
      for (const changed of [{phase:'paused'},{id:'other'},{revision:goal.revision+1},{activation:'disarmed'}])
        assert.equal(stageFollowup(stage,{...state,goal:{...goal,...changed}}),undefined);
      assert.equal(stageFollowup({isError:true,...stage},state),undefined);
      assert.equal(stageFollowup({structuredContent:{data:{status:'reported'}}},state),undefined);
      const next = stageFollowup(stage,state);
      if (continuous) assert.match(next.notice,/自主选下一件/);
      agent.session.append('turn/end',{turn:1,reason:{kind:'stop'}});
      agent.status = 'idle';
      if (next.complete) settleHostGoal('stage closed','complete',ports);
      root.emit('agent/status',{agent,status:'idle'});
      await setImmediate();
      assert.equal(root.goals.get(agent).phase,continuous?'active':'complete');
      assert.deepEqual(queued.map(m=>[m.source.goalId,m.source.round]),
        continuous?[[first.id,1],[first.id,2]]:[[first.id,1]]);
    }
  } finally { await driver.dispose(); await goals.dispose(); await services.dispose(); }
});

test('native work and SDK activity suppress idle even with zero host counters and no task receipt', () => {
  for (const change of [
    x => { x.decisionStability.guards.nativePending = true; },
    x => { x.decisionStability.guards.pending = true; },
    x => { x.decisionStability.guards.nativePending = null; delete x.performanceActivity; },
    x => { x.performanceActivity.mode = 'busy'; },
    x => { x.performanceActivity.mode = 'travel'; },
    x => { x.performanceActivity.observedAt = 0; },
    x => { x.performanceActivity.scopeId = 'another'; },
  ]) {
    const f = fixture();
    f.frame.facts = activity(90_000);
    change(f.frame.facts);
    assert.equal(f.poll(90_000), false, String(change));
    assert.equal(f.advice.snapshot(f.frame).idleCue, undefined);
    f.frame.facts = activity(91_000);
    assert.equal(f.poll(91_000), false);
    f.frame.facts = activity(181_000);
    assert.equal(f.poll(181_000), true);
    assert.equal(f.sent.length, 1);
  }
});

test('SDK work discovered between sample, steer and final admission invalidates the old notice', () => {
  for (const when of ['sample', 'steer', 'admit']) {
    const f = fixture();
    f.frame.facts = activity(90_000);
    f.sample(90_000);
    const busy = () => ({ ...f.frame, facts: activity(90_000, 'busy', true) });
    if (when === 'sample') assert.equal(f.wake.poll(busy()), false);
    if (when === 'steer') assert.equal(f.wake.poll(f.frame, busy), false);
    if (when === 'admit') {
      assert.equal(f.wake.poll(f.frame), true);
      f.agent.status = 'running';
      assert.equal(f.wake.admit(f.sent, () => f.frame), true);
      assert.equal(f.wake.admit(f.sent, busy), false);
      assert.equal(f.wake.admit(f.sent, () => f.frame), false);
      assert.equal(f.wake.admit([{source:{kind:'user'}}], busy), true);
    } else {
      assert.equal(f.wake.poll(f.frame), false);
      assert.equal(f.sent.length, 0);
    }
  }
});

test('Mineflayer performance and queue evidence fence idle without adapter-specific guards', () => {
  for (const facts of [
    {performanceActivity:{mode:'travel',observedAt:90_000}},
    {performanceActivity:{mode:'busy',observedAt:90_000}},
    {liveQueue:{observedAt:90_000,running:null,waiting:[{id:3}]}},
    {liveQueue:{observedAt:90_000,running:null,waiting:[],hold:'pending'}},
    {liveQueue:{observedAt:90_000,running:{id:2},waiting:[]}},
  ]) {
    const f=fixture();
    f.frame.facts=facts;
    assert.equal(f.poll(90_000),false);
  }
  const f=fixture();
  f.frame.facts={decisionStability:{guards:{body:[false,null]}},
    performanceActivity:{mode:'idle',observedAt:90_000},
    liveQueue:{running:null,waiting:[],hold:null,observedAt:90_000}};
  assert.equal(f.poll(90_000),true);
});

test('real events, active work and changed ownership take precedence even after the poll sampled its cue', () => {
  const changes = [
    f => { f.frame.ready = false; }, f => { f.frame.blocked = true; }, f => { f.wake.suspend(); },
    f => { f.frame.barrier = 'write'; }, f => { f.frame.managedPending = true; },
    f => { f.agent.status = 'running'; }, f => { f.agent.inbox.nextTurn.push({}); },
    f => { f.agent.inbox.nextStep.push({}); }, f => { f.agent.session.id = 'another'; },
    f => { f.agents.get = () => ({}); }, f => { f.agents.roots = () => []; },
    f => { f.agents.list = () => [{ id: 'child', status: 'running' }]; f.agents.isOwnedBy = () => true; },
    f => { f.continuation.hold = { goalId: f.goal.id }; },
    f => { f.goal.id = 'replacement'; f.continuation.bind(f.goal); },
    f => { f.goal.objective = 'unrelated'; }, f => { f.goal.revision++; },
    f => { f.goal.activation = 'disarmed'; }, f => { f.goal.roundsStarted = 40; },
    ...['paused', 'complete', 'blocked'].map(phase => f => { f.goal.phase = phase; }),
    ...['generation', 'activeCount', 'detachedCount', 'pendingCalls', 'pendingTactics']
      .map(key => f => { f.execution[key]++; }),
    f => { f.execution.run = 'reconnected'; }, f => { f.execution.revision = 'new'; },
  ];
  for (const change of changes) {
    const f = fixture(); f.sample(90_000); change(f);
    assert.equal(f.wake.poll(f.frame), false, String(change));
    assert.deepEqual(f.sent, []);
  }
  const f = fixture();
  f.sample(90_000);
  f.advice.takeIdleCue(f.frame); // An actual event notification won this poll.
  assert.equal(f.poll(91_000), false);
  f.sample(270_000, { endTurn: true });
  assert.equal(f.wake.poll(f.frame), false);
});

test('a busy turn ending at either SDK deadline leaves one notice for the next eligible poll', () => {
  for (const endFirst of [true, false]) {
    const f = fixture();
    for (const due of [90_000, 270_000]) {
      f.agent.status = 'running';
      if (endFirst) f.sample(due, { endTurn: true });
      assert.equal(f.poll(due), false);
      if (!endFirst) f.sample(due, { endTurn: true });
      f.agent.status = 'idle';
      assert.equal(f.poll(due + 1_000), true);
      assert.equal(f.wake.poll(f.frame), false);
    }
    assert.equal(f.poll(900_000), false);
    assert.deepEqual(f.sent.map(message => message.source.summary),
      ['Minecraft idle readiness initial', 'Minecraft idle readiness retry']);
  }
});

test('a late pause or cancellation fences only the claimed autonomous notice, never an owner message', () => {
  const f = fixture();
  assert.equal(f.poll(90_000), true);
  f.agent.status = 'running';
  const read = () => f.frame;
  assert.equal(f.wake.admit(f.sent, read), true);
  f.goal.phase = 'paused';
  assert.equal(f.wake.admit(f.sent, read), false);
  f.goal.phase = 'active';
  f.wake.suspend();
  assert.equal(f.wake.admit(f.sent, read), false);
  assert.equal(fixture({ autonomousWake: false }).wake.admit(f.sent, read), false);
  assert.equal(f.wake.admit([{ source: { kind: 'user' } }], read), true);
  assert.equal(f.wake.admit([{ source: { kind: 'goal', round: 1 } }], read), true);
  assert.equal(f.poll(270_000), false);
});

test('unknown writes and lost acknowledgements require matching terminal evidence before a new idle period', () => {
  for (const lost of [true, false]) {
    const f = fixture();
    const task = { kind: 'task', id: 'task', terminal: false, evidence: { requestId: 'original', status: 'unknown' } };
    const result = lost ? { data: { requestId: 'original', status: 'unknown', retryAllowed: false } } : { execution: task };
    f.advice.observe(f.frame, 'mc_body', { op: 'act' }, result);
    assert.equal(f.poll(90_000), false);
    const terminal = requestId => ({ ...task, terminal: true, evidence: { requestId, status: 'completed' } });
    f.advice.observe(f.frame, 'mc_body', { op: 'result' }, { execution: terminal('different') });
    assert.equal(f.poll(180_000), false);
    f.advice.observe(f.frame, 'mc_body', { op: 'result' }, { execution: terminal('original') });
    assert.equal(f.poll(180_001), false);
    assert.equal(f.poll(270_001), true);
  }
});

test('managed delivery remains busy between calls and while a terminal acknowledgement is missing', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'wake-managed-'));
  const f = fixture();
  const delivery = createManagedGoalDelivery({
    dataDir, sessionId: owner, runtime: { toolPrefix: 'mc', journal: { scope: 'test-only' } },
    ctx: { sessions: { async flush() {} }, get: () => undefined, logger: () => ({ warn() {} }) },
    tools: [{ name: 'mc_events' }, { name: 'mc_task_agent', inputSchema: { properties: {
      action: { enum: ['start', 'wait', 'status', 'cancel'] },
    } } }],
    client: { async callTool({ name, arguments: args }, _, { signal }) {
      if (args.action === 'wait' || args.after !== undefined) return delay(10_000, undefined, { signal });
      const data = name === 'mc_events' ? { run: 'body', latestCursor: 0 } : { id: args.id, run: args.run };
      return { structuredContent: { data } };
    } },
  });
  try {
    let tool;
    delivery.register({ tools: { register(value) { tool = value; } } });
    assert.equal(delivery.hasPending(), false);
    await tool.execute({ action: 'start', goal: 'test' }, { agent: f.agent, callId: 'task' });
    f.frame.managedPending = delivery.hasPending();
    assert.equal(f.frame.managedPending, true);
    assert.equal(f.poll(90_000), false);
  } finally {
    await delivery.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

function tokenFixture(options = {}, payload = {}) {
  const f = fixture({ recoverMaxTokens: true, ...options });
  const { wake, frame, agent, goal, continuation } = f;
  const max = wake.maxTokens;
  continuation.now = () => frame.nowMs;
  Object.assign(f.execution, { protocol: 'agent-mc-execution-state/v1', scope: 'runtime-receipts' });
  frame.barrier = null;
  const controller = new AbortController();
  const calls = [];
  const ports = { agent, ready: () => frame.ready, flush: async () => { calls.push('flush'); },
    recoverDisarmed: p => max.resume(p, () => frame),
    goals: { get: () => goal, resume(a, ref) {
      assert.equal(a, agent);
      assert.deepEqual(ref, { id: goal.id, revision: goal.revision });
      calls.push('resume'); goal.activation = 'armed'; goal.revision++;
    } } };
  const enter = () => max.enter({ agent, turn: 1, step: 1, signal: controller.signal,
    messages: [{ source: { kind: 'goal', goalId: goal.id, revision: goal.revision, round: goal.roundsStarted + 1 } }],
    ...payload }, () => frame);
  enter();
  const end = (kind = 'max-tokens', disarm = true) => {
    const event = { seq: 21, type: 'turn/end', data: { turn: 1, reason: { kind } } };
    agent.session.seq = 22;
    agent.session.eventAt = seq => seq === 21 ? event : undefined;
    goal.activation = 'disarmed';
    if (disarm) max.activation(goal);
    return max.ended(agent.session, event);
  };
  return { ...f, max, calls, controller, ports, enter, end,
    tick: (time = 30_000) => { frame.nowMs = time; return continuation.tick(ports); } };
}

test('only an opted-in max-tokens end and matching live disarm can restart the native goal once', async () => {
  const f = tokenFixture();
  assert.equal(f.end(), true);
  assert.equal(await f.tick(29_999), false);
  assert.equal(await f.tick(), true);
  assert.deepEqual(f.calls, ['flush', 'resume', 'flush']);
  assert.deepEqual(f.sent, []);
  assert.equal(f.max.stats.state, 'resumed');
  f.enter();
  assert.equal(f.end(), false);
  assert.equal(f.max.stats.state, 'exhausted');
  assert.equal(await f.tick(60_000), false);
  assert.equal(f.max.stats.attempts, 1);
});

test('max-tokens never authorizes an arbitrary disarm, another owner, an aborted turn, or an expired retry', async () => {
  const fixtures = [
    tokenFixture({ recoverMaxTokens: undefined }), tokenFixture({ autonomousWake: false }),
    tokenFixture({ autonomy: { mode: 'bounded' } }), tokenFixture({}, { step: 2 }),
    tokenFixture({}, { messages: [{ source: { kind: 'user' } }] }),
  ];
  for (const f of fixtures) { assert.equal(f.end(), false); assert.equal(await f.tick(), false); }
  for (const kind of ['aborted', 'error', 'cancelled', 'completed', 'blocked']) {
    const f = tokenFixture(); assert.equal(f.end(kind), false); assert.equal(await f.tick(), false);
  }
  const manual = tokenFixture(); manual.end('max-tokens', false); assert.equal(await manual.tick(), false);
  const expired = tokenFixture(); expired.end(); assert.equal(await expired.tick(60_001), false);
  const other = tokenFixture(); other.goal.activation = 'disarmed'; assert.equal(await other.tick(), false);
});

test('max-tokens recovery rechecks authority and real receipts after the durability checkpoint', async () => {
  for (const change of [
    f => f.controller.abort(), f => f.wake.suspend(), f => { f.frame.ready = false; },
    f => { f.goal.phase = 'paused'; }, f => { f.goal.revision++; }, f => { f.goal.id = 'replacement'; },
    f => { f.agent.session.seq++; }, f => { f.agent.inbox.nextTurn.push({}); },
    f => { f.execution.generation++; }, f => { f.execution.revision = 'changed'; },
    f => { f.frame.barrier = 'unresolved'; }, f => { f.frame.managedPending = true; },
    f => { f.advice.pendingBody = { unknown: true, requestId: 'wire-id' }; },
    ...['activeCount', 'detachedCount', 'pendingCalls', 'pendingTactics'].map(key => f => { f.execution[key]++; }),
  ]) {
    const f = tokenFixture();
    assert.equal(f.end(), true);
    f.ports.flush = async () => change(f);
    assert.equal(await f.tick(), false, String(change));
    assert.deepEqual(f.calls, []);
  }
});


// A goal read has four independently observable stages. A synthetic DSH
// result alone, even one with plausible JSON, cannot grant a resume.
function readStep(f, step, adjust = () => {}, append) {
  const { max, agent, frame, execution } = f;
  const signal = f.controller.signal, callId = 'read-' + step, name = 'mymc_guide';
  const requestId = execution.run + ':' + callId;
  const proposal = { id: callId, name, type: 'tool-call', arguments: '{"topic":"world"}' };
  const call = { turn: 1, step, name, callId, arguments: proposal.arguments };
  const done = { turn: 1, step, message: { role: 'tool', toolCallId: callId, isError: false, content: [] } };
  const spec = { name, annotations: { readOnlyHint: true }, tags: ['read'] };
  const outcome = { protocol: 'agent-mc/v1', failed: false, execution: null, text: 'world guide', events: [],
    control: { requestId, turnId: agent.session.id + ':1', barrierAfter: false, endTurnRequested: false, turnEnded: false } };
  const exec = { agent, callId, signal, concludeTurn() { f.yields = (f.yields ?? 0) + 1; } };
  const v = { calls: [proposal], call, done, spec, outcome, exec, args: { topic: 'world' } };
  adjust(v);
  const emit = append ?? ((type, data) => max.event(agent.session, { type, data }));
  emit('assistant/message', { turn: 1, step, message: { role: 'assistant', content: v.calls } });
  if (v.skipCall) return;
  emit('tool/call', call);
  if (v.skipSdk) return;
  const book = f.book ??= new sdk.ReadProgressBook();
  const evidence = book.observe({ goalId: frame.goal.id, run: execution.run, requestId, spec,
    args: v.args, result: {structuredContent: outcome}, execution, scene: frame.facts?.decisionStability });
  max.read(exec, spec, outcome, evidence, () => frame);
  if (!v.skipResult) emit('tool/result', done);
  return evidence;
}
const advanceRead = (f, step, extra = {}) => f.max.enter({ agent: f.agent, turn: 1, step,
  signal: f.controller.signal, messages: [], ...extra }, () => f.frame);
function readFixture(options) {
  const f = tokenFixture(options);
  if (options?.recoverModelTransport) f.frame.facts={world:{key:'test:field',revision:1}};
  f.execution.revision = 'a'.repeat(64);
  f.enter();
  f.goal.roundsStarted++;
  return f;
}

test('an uninterrupted goal keeps its grant only across fully acknowledged SDK reads, including a context checkpoint', async () => {
  const f = readFixture();
  assert.equal(readStep(f, 1)?.knownIdle, true);
  f.max.event(f.agent.session, { type: 'user/message', data: { id:'checkpoint', source: {kind:'compact-checkpoint'} } });
  advanceRead(f, 2);
  assert.equal(readStep(f, 2, v => { v.args = {topic:'skills'}; })?.newInformation, true);
  advanceRead(f, 3);
  f.max.event(f.agent.session,{type:'assistant/message',data:{turn:1,step:3,message:{content:[{type:'text',text:'truncated'}]}}});
  assert.equal(f.end(), true);
  assert.equal(f.max.stats.confirmedReads, 2);
  assert.equal(await f.tick(29_999), false);
  assert.equal(await f.tick(), true);
  assert.deepEqual(f.calls, ['flush', 'resume', 'flush']);
  assert.deepEqual(f.sent, []);
});

test('the SDK repeated-read signal yields a stagnant native turn but not a new page or changed observation', () => {
  for (const change of ['same', 'new page', 'new version']) {
    const f = readFixture();
    for (let i=1; i<=5; i++) {
      if (i>1) advanceRead(f,i);
      const evidence = readStep(f, i, v => {
        if (i===5 && change==='new page') v.args = { topic:'skills' };
        if (i===5 && change==='new version') v.outcome.text = 'changed';
      });
      assert.equal(evidence.repetitive, i===5 && change==='same');
      assert.equal(f.yields ?? 0, i===5 && change==='same' ? 1 : 0);
    }
    assert.equal(f.end('concluded'), false);
    assert.equal(f.max.stats.attempts, 0);
  }
});

test('a proposal, unmatched receipt, write, failed or pending read never carries authority to another step', async () => {
  for(const change of [
    v => { v.calls.push({...v.calls[0],id:'parallel'}); },
    v => { v.calls.length=0; }, v => { v.skipCall=true; }, v => { v.skipSdk=true; }, v => { v.skipResult=true; },
    v => { v.call.arguments='{}'; }, v => { v.call.callId='other'; }, v => { v.call.turn=99; }, v => { v.call.step=2; },
    v => { v.exec.callId='other'; }, v => { v.exec.agent={}; },
    v => { v.spec.name='other'; }, v => { v.spec.tags=['act']; },
    v => { v.outcome.execution={kind:'task',phase:'accepted'}; },
    v => { v.outcome.data={status:'pending'}; }, v => { v.outcome.data={phase:'unknown'}; },
    v => { v.outcome.data={partialReply:true}; }, v => { v.outcome.endsTurn=true; },
    v => { v.outcome.failed=true; }, v => { v.outcome.data={outcomeUnknown:true}; },
    v => { v.outcome.control.requestId='wrong'; }, v => { v.outcome.control.turnId='switched:1'; },
    v => { v.outcome.control.barrierAfter=true; }, v => { v.outcome.control.endTurnRequested=true; },
    v => { v.done.message.toolCallId='other'; }, v => { v.done.message.isError=true; }
  ]) {
    const f = readFixture();
    readStep(f,1,change);
    advanceRead(f,2);
    assert.equal(f.end(),false,String(change));
    assert.equal(await f.tick(),false);
    assert.deepEqual(f.calls,[]);
  }
});

test('operator input, intervening work or another generation revokes a read-only turn before and after the checkpoint', async () => {
  for (const change of [
    f => f.max.event(f.agent.session,{type:'request/error'}),
    f => f.max.event(f.agent.session,{type:'goal/change'}),
    f => f.max.event(f.agent.session,{type:'user/message',data:{id:'user',source:{kind:'user'}}}),
    f => { f.goal.roundsStarted++; }, f => { f.goal.revision++; }, f => { f.goal.activation='disarmed'; },
    f => { f.execution.revision='b'.repeat(64); }, f => { f.execution.generation++; },
    f => { f.execution.pendingCalls=1; }, f => { f.frame.barrier='unresolved'; },
    f => { f.agent.inbox.nextStep.push({}); }, f => { f.frame.ready=false; }, f => { f.controller.abort(); },
    f => { f.frame.facts={world:{key:'minecraft:the_end',revision:2}}; },
    f => { f.frame.facts={performanceActivity:{mode:'busy',observedAt:0}}; }
  ]) {
    const f = readFixture();
    readStep(f,1);
    change(f);
    advanceRead(f,2);
    assert.equal(f.end(), false, String(change));
  }
  for (const extra of [{step:3},{turn:2},{messages:[{source:{kind:'user'}}]},{signal:new AbortController().signal}]) {
    const f=readFixture();
    readStep(f,1); advanceRead(f,2,extra);
    assert.equal(f.end(),false);
  }
  const f=readFixture();
  readStep(f,1); advanceRead(f,2);
  assert.equal(f.end(),true);
  f.ports.flush=async()=>{f.frame.facts={performanceActivity:{mode:'busy',observedAt:30_000}};};
  assert.equal(await f.tick(),false);
  assert.deepEqual(f.calls,[]);
});

for (const withRead of [false,true]) test('installed DSH alone resumes after max-tokens ' +
    (withRead ? 'following one confirmed SDK read' : 'on the first step'), async () => {
  const f = tokenFixture(), root = new Context(), agents = new Map(), queued = [];
  const services = await root.plugin({ name: 'native-truncation', apply(ctx) {
    ctx.provide('agents', { get: id => agents.get(id), list: () => [...agents.values()],
      withoutInitiator: callback => callback(), currentInitiator: () => undefined });
    new SessionStore(ctx);
    new SessionProjectionRegistry(ctx);
    ctx.on('goal/activation-changed', payload => f.max.activation(payload.goal));
    ctx.on('session/event', (session, event) => {
      f.max.event(session,event);
      if (event.type === 'turn/end') f.max.ended(session, event);
    });
  } }).await();
  const goals = await root.plugin(GoalService).await();
  const driver = await root.plugin(roundDriver).await();
  try {
    const agent = f.agent;
    agent.session = root.sessions.create(owner);
    agent.followup = message => { queued.push(message); agent.inbox.nextTurn.push(message); };
    agents.set(agent.id, agent);
    const ports = { ...f.ports, goals: root.goals, flush: () => root.sessions.flush(agent.session) };
    const created = await activateConfiguredGoal(f.config, ports);
    f.frame.goal = created;
    f.continuation.bind(created);
    f.wake.bind(created);
    await setImmediate();
    const message = agent.inbox.nextTurn.shift();
    agent.status = 'running';
    f.execution.revision = 'a'.repeat(64);
    f.max.enter({ agent, turn: 1, step: 1, messages: [message], signal: f.controller.signal }, () => f.frame);
    agent.session.append('user/message', message, { surfaceOp: 'append' });
    if (withRead) {
      f.frame.goal = root.goals.get(agent);
      readStep(f, 1, undefined, (type, data) => agent.session.append(type, data, type === 'tool/call' ? {} : {surfaceOp:'append'}));
      advanceRead(f,2);
    }
    agent.session.append('turn/end', { turn: 1, reason: { kind: 'max-tokens' } });
    agent.status = 'idle';
    f.frame.goal = root.goals.get(agent);
    assert.equal(f.frame.goal.activation, 'disarmed');
    f.frame.nowMs = 30_000;
    assert.equal(await f.continuation.tick(ports), true);
    await setImmediate();
    assert.deepEqual(queued.map(m => [m.source.goalId, m.source.round]), [[created.id, 1], [created.id, 2]]);
    assert.deepEqual(f.sent, []);
  } finally { await driver.dispose(); await goals.dispose(); await services.dispose(); }
});

function deniedStep(f, step, { name = 'mymc_command', args = '{"action":"run","command":"/mycli guild accept x"}',
    preDecision = { kind: 'allow' }, dispatch = false, result, adjust = () => {}, append } = {}) {
  const { max, agent } = f;
  const callId = 'denied-' + step;
  const proposal = { id: callId, name, type: 'tool-call', arguments: args };
  const call = { turn: 1, step, name, callId, arguments: proposal.arguments };
  const denial = result ?? {
    content: [{ type: 'text', text: 'Error: 未接单。可接列表中的查看权限不能代替本人接单许可。' }],
    isError: true, error: { message: '未接单。可接列表中的查看权限不能代替本人接单许可。' },
  };
  const done = { turn: 1, step, message: { role: 'tool', toolCallId: callId, isError: true, content: denial.content } };
  const exec = { agent, callId, name, signal: f.controller.signal };
  const v = { preDecision, dispatch, denial, done, exec, skipPre: false };
  adjust(v);
  const emit = append ?? ((type, data) => max.event(agent.session, { type, data }));
  emit('assistant/message', { turn: 1, step, message: { role: 'assistant', content: [proposal] } });
  emit('tool/call', call);
  if (!v.skipPre) {
    max.notePreExecute(v.exec);
    if (v.preDecision !== undefined) max.notePreExecuteDecision(v.exec, v.preDecision);
  }
  if (v.dispatch) max.noteDispatched(v.exec);
  max.denied(v.exec, v.denial, () => f.frame);
  emit('tool/result', v.done);
}

test('journal reads -> local guard denial -> options -> compaction -> max-tokens resumes once without replaying', async () => {
  const f = readFixture();
  const qSpec = (name, args) => v => {
    v.calls[0].name = name; v.call.name = name; v.spec.name = name; v.args = args;
    v.calls[0].arguments = JSON.stringify(args); v.call.arguments = v.calls[0].arguments;
  };
  assert.equal(readStep(f, 1, qSpec('mymc_query', { query: 'journal', arguments: ['mine'] }))?.knownIdle, true);
  advanceRead(f, 2);
  assert.equal(readStep(f, 2, qSpec('mymc_query', { query: 'journal', arguments: ['available'] }))?.knownIdle, true);
  advanceRead(f, 3);
  assert.equal(readStep(f, 3, qSpec('mymc_query', { query: 'journal', arguments: ['ready'] }))?.knownIdle, true);
  advanceRead(f, 4);
  deniedStep(f, 4);
  assert.equal(f.advice.stats().admitted, 0, 'local guard denial must never count as an admitted server action');
  advanceRead(f, 5);
  assert.equal(readStep(f, 5, qSpec('mymc_options', {}))?.knownIdle, true);
  f.max.event(f.agent.session, { type: 'user/message', data: { id: 'cp', source: { kind: 'compact-checkpoint' } } });
  advanceRead(f, 6);
  f.max.event(f.agent.session, { type: 'assistant/message', data: { turn: 1, step: 6, message: { content: [{ type: 'text', text: 'repeated...' }] } } });
  assert.equal(f.end(), true);
  assert.equal(f.max.stats.confirmedReads, 4);
  assert.equal(f.max.stats.confirmedDenials, 1);
  assert.equal(await f.tick(29_999), false);
  assert.equal(await f.tick(), true);
  assert.deepEqual(f.calls, ['flush', 'resume', 'flush']);
  assert.deepEqual(f.sent, []);
  assert.equal(f.max.stats.state, 'resumed');
  assert.equal(f.advice.stats().admitted, 0);

  // Manual pause still wins even with a proven pre-dispatch denial.
  const paused = readFixture();
  deniedStep(paused, 1);
  advanceRead(paused, 2);
  assert.equal(paused.end(), true);
  paused.ports.flush = async () => { paused.goal.phase = 'paused'; };
  assert.equal(await paused.tick(), false);
  assert.deepEqual(paused.calls, []);
});

test('pre-execute deny without dispatch is eligible, while dispatched errors, aborts and ambiguous results fail closed', async () => {
  const allowedDeny = readFixture();
  deniedStep(allowedDeny, 1, { preDecision: { kind: 'deny', info: { code: 'MC_TOOL_NOT_OFFERED' }, reason: 'omitted' } });
  advanceRead(allowedDeny, 2);
  assert.equal(allowedDeny.end(), true);
  assert.equal(allowedDeny.max.stats.confirmedReads, 0);
  assert.equal(allowedDeny.max.stats.confirmedDenials, 1);
  assert.equal(await allowedDeny.tick(), true);

  for (const adjust of [
    v => { v.dispatch = true; },
    v => { v.skipPre = true; },
    v => { v.preDecision = undefined; },
    v => { v.preDecision = { kind: 'cancel' }; },
    v => { v.preDecision = { kind: 'ask', reason: 'needs user' }; },
    v => { v.denial = { ...v.denial, structuredContent: { data: { status: 'unknown' } } }; },
    v => { v.denial = { ...v.denial, value: { ok: false } }; },
    v => { v.denial = { ...v.denial, isError: false }; },
    v => { v.denial = { ...v.denial, error: { message: '' } }; },
    v => { v.denial = { ...v.denial, error: { message: 'aborted', info: { code: 'ABORTED' } } }; },
    v => { v.done.message.isError = false; },
    v => { v.exec = { ...v.exec, callId: 'wrong' }; },
    v => { v.exec = { ...v.exec, name: 'other' }; },
    v => { v.exec = { ...v.exec, agent: {} }; },
    v => { v.exec = { ...v.exec, signal: AbortSignal.abort() }; },
  ]) {
    const f = readFixture();
    deniedStep(f, 1, { adjust });
    advanceRead(f, 2);
    assert.equal(f.end(), false, String(adjust));
    assert.equal(await f.tick(), false);
    assert.deepEqual(f.calls, []);
  }

  for (const mutate of [
    f => { f.frame.facts = { performanceActivity: { mode: 'busy', observedAt: 0 } }; },
    f => { f.execution.revision = 'b'.repeat(64); },
    f => { f.goal.phase = 'paused'; },
    f => { f.frame.facts = { world: { key: 'minecraft:the_nether', revision: 2 } }; },
  ]) {
    const f = readFixture();
    const adjust = () => mutate(f);
    deniedStep(f, 1, { adjust });
    advanceRead(f, 2);
    assert.equal(f.end(), false, String(mutate));
  }
});

test('max-tokens recovery resets only after sustained healthy turns, backs off, and caps hourly storms', async () => {
  const f = tokenFixture();
  const cycle = async (expectedDelay, turn) => {
    const start = f.frame.nowMs;
    f.max.enter({ agent: f.agent, turn, step: 1, signal: f.controller.signal,
      messages: [{ source: { kind: 'goal', goalId: f.goal.id, revision: f.goal.revision, round: f.goal.roundsStarted + 1 } }] }, () => f.frame);
    const event = { seq: 20 + turn * 10, type: 'turn/end', data: { turn, reason: { kind: 'max-tokens' } } };
    f.agent.session.seq = event.seq + 1;
    f.agent.session.eventAt = seq => seq === event.seq ? event : undefined;
    f.goal.activation = 'disarmed';
    f.max.activation(f.goal);
    assert.equal(f.max.ended(f.agent.session, event, start), true);
    assert.equal(await f.tick(start + expectedDelay - 1), false);
    assert.equal(await f.tick(start + expectedDelay), true);
  };
  const healthy = (count, advanceMs, baseTurn) => {
    for (let i = 0; i < count; i++) {
      f.frame.nowMs += i === count - 1 ? advanceMs : 0;
      f.max.ended(f.agent.session, { seq: 100 + baseTurn + i, type: 'turn/end', data: { turn: baseTurn + i, reason: { kind: 'completed' } } }, f.frame.nowMs);
    }
  };

  await cycle(30_000, 1);
  assert.equal(f.max.stats.totalResumes, 1);
  // Fewer than 3 healthy turns or less than 10 minutes cannot re-arm recovery.
  healthy(2, 11 * 60_000, 2);
  assert.equal(f.max.stats.attempts, 1);
  f.max.ended(f.agent.session, { seq: 120, type: 'turn/end', data: { turn: 4, reason: { kind: 'completed' } } }, f.frame.nowMs);
  assert.equal(f.max.stats.attempts, 0);
  assert.equal(f.max.stats.state, 'idle');

  await cycle(60_000, 5);
  assert.equal(f.max.stats.totalResumes, 2);
  healthy(3, 11 * 60_000, 6);
  assert.equal(f.max.stats.attempts, 0);

  await cycle(120_000, 9);
  assert.equal(f.max.stats.totalResumes, 3);
  // Within the same rolling hour, 3 resumes hit the hourly cap even after healthy turns.
  healthy(3, 11 * 60_000, 10);
  assert.equal(f.max.stats.attempts, 1);
  // Once the earliest resume ages past 1 hour, a healthy turn restores recovery.
  healthy(1, 30 * 60_000, 13);
  assert.equal(f.max.stats.attempts, 0);
  assert.equal(f.max.stats.state, 'idle');

  // Failed resume must never auto-reset.
  const failed = tokenFixture();
  assert.equal(failed.end(), true);
  failed.ports.goals.resume = () => { throw Error('disk full'); };
  await assert.rejects(() => failed.tick(), /disk full/);
  assert.equal(failed.max.stats.state, 'failed');
  failed.frame.nowMs += 2 * 60 * 60_000;
  for (let i = 0; i < 5; i++) {
    failed.max.ended(failed.agent.session, { seq: 50 + i, type: 'turn/end', data: { turn: 10 + i, reason: { kind: 'completed' } } }, failed.frame.nowMs);
  }
  assert.equal(failed.max.stats.state, 'failed');
  assert.equal(failed.max.stats.attempts, 1);
});

test('real dsh-tools guard denial preserves max-tokens recovery and resumes round 2 without replay', async () => {
  const f = tokenFixture(), root = new Context(), agents = new Map(), queued = [];
  let commandDispatches = 0;
  const services = await root.plugin({ name: 'real-guard-truncation', apply(ctx) {
    ctx.provide('agents', { get: id => agents.get(id), list: () => [...agents.values()],
      withoutInitiator: callback => callback(), currentInitiator: () => undefined });
    new SessionStore(ctx);
    new SessionProjectionRegistry(ctx);
    ctx.on('goal/activation-changed', payload => f.max.activation(payload.goal));
    ctx.on('session/event', (session, event) => {
      f.max.event(session, event);
      if (event.type === 'turn/end') f.max.ended(session, event);
    });
  } }).await();
  const prompts = await root.plugin(systemPrompt.default ?? systemPrompt).await();
  const tools = await root.plugin(ToolRuntime).await();
  const goals = await root.plugin(GoalService).await();
  const driver = await root.plugin(roundDriver).await();
  try {
    root.on('tools/pre-execute', async (exec, next) => {
      if (exec.agent?.id === owner) f.max.notePreExecute(exec);
      const decision = await next();
      if (exec.agent?.id === owner) f.max.notePreExecuteDecision(exec, decision);
      return decision;
    });
    root.on('tools/execute', (exec, next) => {
      if (exec.agent?.id === owner) f.max.noteDispatched(exec);
      return next();
    });
    root.on('tools/post-execute', (exec, result, next) => {
      if (exec.agent?.id === owner) f.max.denied(exec, result, () => f.frame);
      return next();
    });
    root.tools.guard(exec => exec.name === 'mymc_command' ? '未接单。' : undefined);
    root.tools.register({
      name: 'mymc_command',
      description: 'command fixture',
      parameters: { type: 'object', properties: { action: { type: 'string' }, command: { type: 'string' } }, required: ['action', 'command'] },
      output: { schema: { type: 'object' }, render: (_a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
      isConcurrencySafe: () => false,
      execute: async () => { commandDispatches++; return { ok: true }; },
    });
    const agent = f.agent;
    agent.session = root.sessions.create(owner);
    agent.followup = message => { queued.push(message); agent.inbox.nextTurn.push(message); };
    agents.set(agent.id, agent);
    const ports = { ...f.ports, goals: root.goals, flush: () => root.sessions.flush(agent.session) };
    const created = await activateConfiguredGoal(f.config, ports);
    f.frame.goal = created;
    f.continuation.bind(created);
    f.wake.bind(created);
    await setImmediate();
    const message = agent.inbox.nextTurn.shift();
    agent.status = 'running';
    f.execution.revision = 'a'.repeat(64);
    f.max.enter({ agent, turn: 1, step: 1, messages: [message], signal: f.controller.signal }, () => f.frame);
    agent.session.append('user/message', message, { surfaceOp: 'append' });
    f.frame.goal = root.goals.get(agent);
    readStep(f, 1, v => {
      v.calls[0].name = 'mymc_query'; v.call.name = 'mymc_query'; v.spec.name = 'mymc_query';
      v.args = { query: 'journal', arguments: ['mine'] };
      v.calls[0].arguments = JSON.stringify(v.args); v.call.arguments = v.calls[0].arguments;
    }, (type, data) => agent.session.append(type, data, type === 'tool/call' ? {} : { surfaceOp: 'append' }));
    advanceRead(f, 2);
    const argsJson = '{"action":"run","command":"/mycli guild accept x"}';
    agent.session.append('assistant/message', { turn: 1, step: 2, message: { role: 'assistant', content: [{ id: 'cmd-2', name: 'mymc_command', type: 'tool-call', arguments: argsJson }] } }, { surfaceOp: 'append' });
    agent.session.append('tool/call', { turn: 1, step: 2, name: 'mymc_command', callId: 'cmd-2', arguments: argsJson }, {});
    const result = await executeNativeToolCall(root.tools, {
      agent, signal: f.controller.signal, callId: 'cmd-2', name: 'mymc_command',
      arguments: { action: 'run', command: '/mycli guild accept x' },
    });
    assert.equal(commandDispatches, 0);
    assert.equal(result.isError, true);
    agent.session.append('tool/result', { turn: 1, step: 2, message: { role: 'tool', toolCallId: 'cmd-2', isError: true, content: result.content } }, { surfaceOp: 'append' });
    advanceRead(f, 3);
    readStep(f, 3, v => {
      v.calls[0].name = 'mymc_options'; v.call.name = 'mymc_options'; v.spec.name = 'mymc_options'; v.args = {};
      v.calls[0].arguments = '{}'; v.call.arguments = '{}';
    }, (type, data) => agent.session.append(type, data, type === 'tool/call' ? {} : { surfaceOp: 'append' }));
    advanceRead(f, 4);
    agent.session.append('turn/end', { turn: 1, reason: { kind: 'max-tokens' } });
    agent.status = 'idle';
    f.frame.goal = root.goals.get(agent);
    assert.equal(f.frame.goal.activation, 'disarmed');
    assert.equal(f.max.stats.confirmedReads, 2);
    assert.equal(f.max.stats.confirmedDenials, 1);
    f.frame.nowMs = 30_000;
    assert.equal(await f.continuation.tick(ports), true);
    await setImmediate();
    assert.deepEqual(queued.map(m => [m.source.goalId, m.source.round]), [[created.id, 1], [created.id, 2]]);
    assert.equal(commandDispatches, 0);
    assert.deepEqual(f.sent, []);
  } finally { await driver.dispose(); await goals.dispose(); await tools.dispose(); await prompts.dispose(); await services.dispose(); }
});

function memoryStep(f, step, args, { name = 'mymc_memory', outcomeAdjust = () => {}, specName } = {}) {
  const { max, agent, execution } = f;
  const callId = 'mem-' + step;
  const rawArgs = JSON.stringify(args);
  const proposal = { id: callId, name, type: 'tool-call', arguments: rawArgs };
  const call = { turn: 1, step, name, callId, arguments: rawArgs };
  const outcome = {
    protocol: 'agent-mc/v1', failed: false, endsTurn: false, execution: null, events: [], blobs: [],
    meta: { gameMemory: { persistent: true, total: 16, entries: [] } },
    control: { protocol: 'agent-mc/v1', requestId: execution.run + ':' + callId, turnId: agent.session.id + ':1', barrierAfter: false, endTurnRequested: false, turnEnded: false },
  };
  outcomeAdjust(outcome);
  max.event(agent.session, { type: 'assistant/message', data: { turn: 1, step, message: { role: 'assistant', content: [proposal] } } });
  max.event(agent.session, { type: 'tool/call', data: call });
  max.read({ agent, callId, name, signal: f.controller.signal, concludeTurn() { throw Error('unexpected yield'); } },
    { name: specName ?? name }, outcome, null, () => f.frame);
  max.event(agent.session, { type: 'tool/result', data: { turn: 1, step, message: { role: 'tool', toolCallId: callId, isError: false, content: [{ type: 'text', text: '{}' }] } } });
}

test('turn 2402 replay: journal -> mymc_memory(search) -> compaction -> journal -> mymc_memory(search) -> max-tokens resumes with hint', async () => {
  const f = readFixture();
  const qSpec = (name, args) => v => {
    v.calls[0].name = name; v.call.name = name; v.spec.name = name; v.args = args;
    v.calls[0].arguments = JSON.stringify(args); v.call.arguments = v.calls[0].arguments;
  };
  assert.equal(readStep(f, 1, qSpec('mymc_query', { query: 'journal', arguments: ['mine'] }))?.knownIdle, true);
  advanceRead(f, 2);
  memoryStep(f, 2, { action: 'search', query: 'cartographer', limit: 3 });
  f.max.event(f.agent.session, { type: 'compaction/start', data: { compactionId: 'c1', turn: 1 } });
  f.max.event(f.agent.session, { type: 'compaction/summary', data: { compactionId: 'c1', summary: [] } });
  f.max.event(f.agent.session, { type: 'user/message', data: { id: 'cp', source: { kind: 'compact-checkpoint' } } });
  f.max.event(f.agent.session, { type: 'compaction/end', data: { compactionId: 'c1', turn: 1 } });
  f.max.event(f.agent.session, { type: 'request/header', data: { header: {} } });
  advanceRead(f, 3);
  assert.equal(readStep(f, 3, qSpec('mymc_query', { query: 'journal', arguments: ['story', '2'] }))?.knownIdle, true);
  advanceRead(f, 4);
  assert.equal(readStep(f, 4, qSpec('mymc_query', { query: 'journal', arguments: ['available'] }))?.knownIdle, true);
  advanceRead(f, 5);
  memoryStep(f, 5, { action: 'search', query: 'woodland mansion', limit: 5 });
  advanceRead(f, 6);
  f.max.event(f.agent.session, { type: 'assistant/message', data: { turn: 1, step: 6, message: { content: [{ type: 'text', text: 'repeat loop...' }] } } });
  assert.equal(f.end(), true);
  assert.equal(f.max.stats.confirmedReads, 5);
  assert.equal(f.max.stats.confirmedDenials, 0);
  assert.equal(await f.tick(), true);
  assert.match(f.max.recoveryHint(f.goal), /重复循环/);
  assert.equal(f.max.recoveryHint({ id: 'other' }), undefined);
  f.max.ended(f.agent.session, { seq: 999, type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } });
  assert.equal(f.max.recoveryHint(f.goal), undefined);
});

test('mymc_memory read-only recovery rejects writes, missing gameMemory, errors, execution receipts and wrong requestId', () => {
  for (const args of [
    { action: 'remember', kind: 'note', summary: 'x', content: 'y', source: { kind: 'agent_note' } },
    { action: 'capture' },
    { action: 'revise', id: '1' },
    { action: 'archive', id: '1' },
    { action: 'delete' },
  ]) {
    const f = readFixture();
    memoryStep(f, 1, args);
    advanceRead(f, 2);
    assert.equal(f.end(), false, JSON.stringify(args));
  }
  for (const outcomeAdjust of [
    o => { delete o.meta.gameMemory; },
    o => { o.failed = true; },
    o => { o.execution = { kind: 'task', id: 't1' }; },
    o => { o.control.requestId = 'wrong:mem-1'; },
    o => { o.data = { outcomeUnknown: true }; },
    o => { o.endsTurn = true; },
  ]) {
    const f = readFixture();
    memoryStep(f, 1, { action: 'search', query: 'x' }, { outcomeAdjust });
    advanceRead(f, 2);
    assert.equal(f.end(), false, String(outcomeAdjust));
  }
  for (const okArgs of [{ action: 'help' }, { action: 'get', id: '1' }, {}]) {
    const f = readFixture();
    memoryStep(f, 1, okArgs);
    advanceRead(f, 2);
    assert.equal(f.end(), true, JSON.stringify(okArgs));
  }
});


// Mirrors the persisted failure shape after two journal pages in one round.
// A provider error with any partial output must not authorize a new round.
function transportStop(f, { code='TRANSPORT', terminal=code, extra=[], turn=1, step=3, disarm=true }={}) {
  const {max,agent,goal}=f;
  const failure={code};
  max.event(agent.session,{type:'assistant/attempt',data:{turn,step,stream:[
    ...extra, {type:'chunk',chunk:{type:'finish',reason:{kind:'error',failure}}}
  ]}});
  const event={seq:21,type:'turn/end',data:{turn:1,reason:{kind:'error',error:{code:terminal}}}};
  agent.session.seq=22;
  agent.session.eventAt=seq=>seq===21?event:undefined;
  goal.activation='disarmed';
  if(disarm) max.activation(goal);
  return max.ended(agent.session,event);
}
function twoPages(enabled=true){
  const f=readFixture({recoverModelTransport:enabled});
  for(const step of [1,2]){
    readStep(f,step,v=>{
      v.spec.name=v.call.name=v.calls[0].name='mymc_query';
      v.args={query:'journal',arguments:step===1?['mine']:['mine','2']};
      v.calls[0].arguments=v.call.arguments=JSON.stringify(v.args);
      v.outcome.text='journal page '+step;
    });
    advanceRead(f,step+1);
  }
  return f;
}
test('an empty provider transport failure after two acknowledged pages resumes the same continuous goal once', async()=>{
  const f=twoPages();
  assert.equal(transportStop(f),true);
  assert.equal(f.max.stats.confirmedReads,2);
  assert.equal(f.max.stats.reason,'transport');
  assert.equal(await f.tick(29999),false);
  assert.equal(await f.tick(),true);
  assert.equal(await f.tick(31000),false);
  assert.deepEqual(f.calls,['flush','resume','flush']);
  assert.deepEqual(f.sent,[]);
  assert.match(f.max.recoveryHint(f.goal),/连接/);
});
test('transport recovery fails closed for partial output, stale ownership, ambiguous execution and human intervention', async()=>{
  assert.equal(transportStop(twoPages(false)),false);
  for(const options of [{code:'ABORTED'},{code:'STREAM_CLOSED'},{terminal:'CONTEXT_WINDOW'},
    {extra:[{type:'chunk',chunk:{type:'text',text:'partial'}}]},{turn:2},{step:2},{disarm:false}]){
    const f=twoPages(); transportStop(f,options); assert.equal(await f.tick(),false);
    assert.deepEqual(f.calls,[]);
  }
  for(const change of [f=>f.controller.abort(),f=>f.frame.ready=false,f=>f.goal.revision++,
    f=>f.execution.generation++,f=>f.execution.pendingCalls++,f=>f.frame.facts.world.key='other',
    f=>f.agent.inbox.nextTurn.push({id:'user'}),f=>f.execution.latestTerminal={phase:'unknown'}]){
    const f=twoPages(); assert.equal(transportStop(f),true);change(f);
    assert.equal(await f.tick(),false); assert.deepEqual(f.calls,[]);
  }
  const f=readFixture({recoverModelTransport:true});readStep(f,1,v=>{v.skipResult=true});advanceRead(f,2);
  assert.equal(transportStop(f,{step:2}),false);
  const manual=readFixture();assert.equal(manual.end('error'),false);
});

test('installed round driver disarms on agent/error before turn/end and recovers only the same silent attempt', async () => {
  const f = tokenFixture({ recoverModelTransport: true });
  const root = new Context(), agents = new Map(), queued = [], seen = [];
  const services = await root.plugin({name: 'transport-events', apply(ctx) {
    ctx.provide('agents', { get:id => agents.get(id), list:() => [...agents.values()],
      withoutInitiator: callback => callback(), currentInitiator: () => undefined });
    new SessionStore(ctx);
    new SessionProjectionRegistry(ctx);
    ctx.on('goal/activation-changed', ({goal}) => {
      if (goal?.activation === 'disarmed') seen.push('disarm');
      f.max.activation(goal);
    });
    ctx.on('agent/error', payload => f.max.agentError(payload));
    ctx.on('session/event', (session,event) => {
      f.max.event(session,event);
      if (event.type === 'turn/end') {
        seen.push('end');
        f.max.ended(session,event);
      }
    });
  }}).await();
  const goals = await root.plugin(GoalService).await();
  const driver = await root.plugin(roundDriver).await();
  try {
    const {agent} = f;
    agent.session = root.sessions.create(owner);
    agent.followup = message => { queued.push(message); agent.inbox.nextTurn.push(message); };
    agents.set(agent.id, agent);
    const ports = { ...f.ports, goals: root.goals, flush: () => root.sessions.flush(agent.session) };
    const created = await activateConfiguredGoal(f.config, ports);
    f.frame.goal = created;
    f.frame.facts = {world:{key:'fixture:land', revision:5}};
    f.continuation.bind(created);
    f.wake.bind(created);
    await setImmediate();
    const message = agent.inbox.nextTurn.shift();
    agent.status = 'running';
    const step = {turn:1,step:1}, failure = {code:'TRANSPORT',message:'fixture'};
    agent.session.append('turn/start', {turn:1});
    agent.session.append('step/start', step);
    f.max.enter({ agent,...step,messages:[message],signal:f.controller.signal },()=>f.frame);
    agent.session.append('user/message',message,{surfaceOp:'append'});
    agent.session.append('assistant/attempt',{...step,stream:[
      {type:'chunk',chunk:{type:'finish',reason:{kind:'error',failure}}}]});
    agent.session.append('step/end',step);
    root.emit('agent/error',{agent,...step,error:{failure}});
    agent.session.append('turn/end',{turn:1,reason:{kind:'error',error:failure}});
    agent.status='idle';
    f.frame.goal=root.goals.get(agent);
    assert.deepEqual(seen.slice(-2),['disarm','end']);
    assert.equal(f.frame.goal.activation,'disarmed');
    f.frame.nowMs=30_000;
    assert.equal(await f.continuation.tick(ports),true);
    await setImmediate();
    assert.deepEqual(queued.map(m => [m.source.goalId,m.source.round]),[[created.id,1],[created.id,2]]);
    assert.deepEqual(f.sent,[]);
  } finally { await driver.dispose(); await goals.dispose(); await services.dispose(); }
});
