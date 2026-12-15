import assert from 'node:assert/strict';
import test from 'node:test';
import * as sdk from 'agent-mc-world/client';
import { CoreGoalAdvice } from '../src/harness-autonomy.mjs';

const withPlanner = sdk.ActivityPlanner ? test : test.skip;
const move = { steps: [{ skill: 'goto', at: [1, 2] }], queue: 'append' };
const stage = { stageId: 'task/1', options: [{ id: 'check-room', kind: 'prepare', available: true, value: 6 }] };
function fixture(port = () => stage, core = sdk) {
  const frame = { nowMs: 1000, ready: true, goal: { id: 'a', phase: 'active', activation: 'armed', objective: 'work' },
    execution: { phase: 'started', run: 'r', generation: 1, activeCount: 0, detachedCount: 0, pendingCalls: 0, pendingTactics: 0 },
    facts: { world: { key: 'server:world' }, decisionStability: { route: { generation: 1 } } } };
  const advice = new CoreGoalAdvice(core, port);
  const observe = (id, args = move, tool = 'mymc_do', owner = advice.capture(frame, tool, args)) =>
    advice.observe(frame, tool, args, { execution: { id, kind: 'task', terminal: false, phase: 'accepted', goalCompleted: false } }, null, owner);
  const sample = (...events) => {
    advice.sample(frame, { events });
    return advice.snapshot(frame);
  };
  const event = (id, phase = 'blocked', status = 'unchanged', reason = 'no_path') => ({
    type: 'mymc.task', contextDelivery: 'deliver', ts: new Date(frame.nowMs).toISOString(), run: frame.execution.run,
    execution: { kind: 'task', id, phase, terminal: true, goalCompleted: false, evidence: { steps: [
      { skill: 'goto', outcome: phase === 'completed' ? 'ok' : 'fail', decision: { reason },
        observedEffect: { schema: 'agent-mc-observed-effect/v1', skill: 'goto', status,
          changed: { position: status === 'changed' }, goalVerified: false } }
    ] } }
  });
  return { frame, advice, observe, sample, event };
}

test('older SDKs without optional planner exports do not invoke the host port or change the body', () => {
  let calls = 0;
  const f = fixture(() => { calls++; }, { ...sdk, ActivityPlanner: undefined, BlockedWorkFeedback: undefined });
  f.observe('t:1');
  assert.equal(f.sample(f.event('t:1')).activity, undefined);
  assert.equal(f.advice.stats().admitted, 0);
  assert.equal(calls, 0);
});

withPlanner('owned, distinct task terminals feed SDK replan, with no repeated-read or position credit', () => {
  const { frame, observe, sample, event, advice } = fixture();
  for (let n = 0; n < 12; n++) {
    advice.observe(frame, 'mymc_query', {}, {}, { knownIdle: true, selectorHash: 'same', newInformation: false });
    assert.equal(sample().activity.stagnant, 0);
  }
  observe('t:1');
  const blocked = event('t:1', 'blocked', 'unchanged', 'unstructured failure description');
  assert.equal(sample(blocked, blocked).activity.stagnant, 1);
  observe('t:1');
  assert.equal(sample(blocked).activity.stagnant, 1);
  observe('t:2');
  assert.equal(sample(event('t:2', 'completed', 'changed')).activity.stagnant, 1);
  observe('t:3');
  const next = sample(event('t:3', 'completed')).activity;
  assert.equal(next.stage, 'replan');
  assert.equal(next.optionId, 'check-room');
  assert.equal(sample().activity.stagnant, 2);
  assert.deepEqual(advice.stats(), { admitted: 3, terminals: 3, blocked: 1, unchanged: 1, advanced: 0, cues: 0, replans: 1 });
  const snapshot = advice.stats();
  snapshot.terminals = 0;
  assert.equal(advice.stats().terminals, 3);
});

withPlanner('SDK blocked work cues require owned matching terminal IDs, fresh world and actual failures', () => {
  const { frame, observe, sample, event, advice } = fixture();
  observe('other', { steps: [{ skill: 'wait' }] });
  observe('dry', { steps: [{ skill: 'goto', dryRun: true }] });
  observe('test', move, 'mymc_scout');
  observe('t:1', move, 'mc_do');
  const one = { ...event('t:1'), type: 'minecraft.task' };
  assert.equal(sample(event('other'), event('dry'), event('test'), { ...one, run: 'foreign' },
    { ...one, contextDelivery: 'archive-only' }, { ...one, meta: { priorMap: true } },
    { ...one, meta: { workerOwnedExecution: true } }, { ...one, type: 'mymc.event' },
    { ...one, execution: { ...one.execution, kind: 'method' } }).activity.stagnant, 0);
  assert.equal(sample(one).blockedWork, undefined);
  observe('t:2');
  observe('t:3');
  const { blockedWork } = sample(event('t:2'), event('t:3'));
  assert.deepEqual(blockedWork, { skill: 'goto', reason: 'no_path', attempts: 3, stage: 'inspect' });
  assert.equal(advice.stats().cues, 1);
  frame.nowMs += 30_001;
  assert.equal(sample().blockedWork, undefined);
});

withPlanner('idle admission drains fresh effects once, ignores old ones, and preserves unknown body lookup', () => {
  const { observe, sample, event, frame, advice } = fixture();
  observe('t:1');
  frame.execution.activeCount = 1;
  assert.equal(sample(event('t:1')).activity.stage, 'wait');
  frame.execution.activeCount = 0;
  assert.equal(sample().activity.stagnant, 1);
  observe('t:2');
  frame.barrier = 'busy';
  assert.equal(sample(event('t:2')).activity.stage, 'wait');
  frame.nowMs += 30_001;
  frame.barrier = null;
  assert.equal(sample().activity.stagnant, 1);
  observe('t:3');
  assert.equal(sample(event('t:3', 'blocked', 'unknown', 'unknown-delivery')).activity.stagnant, 1);
  advice.observe(frame, 'mc_body', { op: 'act' }, { data: { status: 'unknown', retryAllowed: false, requestId: 'original' } });
  const snapshot = sample(event('foreign'));
  assert.equal(snapshot.originalRequestId, 'original');
  assert.equal(snapshot.activity.stage, 'reconcile');
});

withPlanner('a pending dispatch cannot leak across disconnected, changed-owner, world or body boundaries', () => {
  for (const mutate of [
    f => { f.frame.ready = false; f.sample(); f.frame.ready = true; },
    f => { f.frame.goal.id = 'other'; },
    f => { f.frame.goal.objective = 'new'; },
    f => { f.frame.facts.world.key = 'server:other'; },
    f => { f.frame.facts.decisionStability.route.generation++; },
    f => { f.frame.execution.generation++; },
  ]) {
    const f = fixture();
    f.observe('a');
    const owner = f.advice.capture(f.frame, 'mymc_do', move);
    mutate(f);
    f.observe('b', move, 'mymc_do', owner);
    assert.equal(f.sample(f.event('a'), f.event('b')).activity.stagnant, 0);
  }
});

withPlanner('stage identity, option attribution, cooperation readiness and unavailable bodies are fail-closed', () => {
  const view = { ...stage, options: [
    { id: 'meet', kind: 'cooperate', available: true, value: 10 },
    { id: 'look-around', kind: 'explore', available: true, value: 7 },
  ] };
  const f = fixture(() => view);
  assert.equal(f.sample().activity.optionId, 'goal');
  view.options[0].partnerReady = true;
  assert.equal(f.sample().activity.optionId, 'meet');
  view.goalOptionId = null;
  f.observe('unrelated');
  assert.equal(f.sample(f.event('unrelated')).activity.stagnant, 0);
  view.goalOptionId = 'look-around';
  f.observe('walk');
  f.sample(f.event('walk', 'completed', 'changed'));
  assert.equal(f.advice.stats().advanced, 1);
  f.observe('old');
  view.stageId = 'task/2';
  assert.equal(f.sample().activity.stagnant, 0);
  view.stageId = 'task/1';
  assert.equal(f.sample(f.event('old')).activity.stagnant, 0);
  f.frame.facts.world.key = null;
  f.observe('nowhere');
  assert.equal(f.sample(f.event('nowhere')).activity.stagnant, 0);
});

withPlanner('a step-window hold receives its previously admitted terminal but grants no wake or new dispatch', () => {
  for (const valid of [true, false]) {
    const f = fixture();
    f.frame.goal.revision = 11;
    f.sample();
    f.observe('native:2');
    f.frame.goal.activation = 'disarmed';
    f.frame.ownedHold = {goalId:'a',revision:valid ? 11 : 10,reason:'step-window'};
    assert.equal(f.sample(), undefined);
    assert.equal(f.advice.capture(f.frame, 'mymc_do', move), null);
    f.frame.nowMs += 19000;
    assert.equal(f.sample(f.event('native:2')), undefined);
    assert.equal(f.advice.takeIdleCue(f.frame), undefined);
    f.frame.goal.activation = 'armed';
    f.frame.ownedHold = null;
    f.frame.nowMs += 1500;
    assert.equal(f.sample().activity.stagnant, valid ? 1 : 0);
    assert.equal(f.advice.stats().terminals, valid ? 1 : 0);
    assert.equal(f.sample(f.event('native:2')).activity.stagnant, valid ? 1 : 0);
  }
});
withPlanner('manual disarm clears previously admitted task ownership', () => {
  const f = fixture();
  f.observe('native:3');
  f.frame.goal.activation = 'disarmed';
  f.sample();
  f.frame.goal.activation = 'armed';
  assert.equal(f.sample(f.event('native:3')).activity.stagnant,0);
  assert.equal(f.advice.stats().terminals,0);
});
