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
import * as sdk from 'agent-mc-world/client';
import { AutonomousContinuation, AutonomousWake, CoreGoalAdvice, readAutonomyState } from '../src/harness-autonomy.mjs';
import { activateConfiguredGoal, stageFollowup, settleHostGoal } from '../src/harness-goal.mjs';
import { configuredBody } from '../src/harness-composition.mjs';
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
function readFixture() {
  const f = tokenFixture();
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
