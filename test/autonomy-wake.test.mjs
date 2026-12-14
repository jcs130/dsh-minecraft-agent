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
import { AutonomousContinuation, AutonomousWake, CoreGoalAdvice } from '../src/harness-autonomy.mjs';
import { activateConfiguredGoal } from '../src/harness-goal.mjs';
import { createManagedGoalDelivery } from '../src/harness-managed-goals.mjs';

const owner = 'owner';
function fixture(options = {}, core = sdk) {
  const config = { goal: 'Collect wood', autonomousWake: true, ...options };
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
    { autonomy: { mode: 'bounded' } }, { goal: '  ' }, { goal: 'another' }]) {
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
  f.sample(90_000); // A real inbox notification consumed this poll.
  assert.equal(f.poll(91_000), false);
  f.sample(270_000, { endTurn: true });
  assert.equal(f.wake.poll(f.frame), false);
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
