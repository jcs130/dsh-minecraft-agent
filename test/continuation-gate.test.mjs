import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AutonomousContinuation, CoreGoalAdvice, continuationGate } from '../src/harness-autonomy.mjs';

function fixture() {
  const sessionId = 'owner', agent = { id: sessionId, status: 'idle', session: { id: sessionId },
    inbox: { nextStep: [], nextTurn: [] } };
  const agents = { get: () => agent, roots: () => [agent], isOwnedBy: () => false, list: () => [agent] };
  const goal = { id: 'follow', revision: 1, roundsStarted: 39, maxGoalRounds: 40, phase: 'active', activation: 'armed' };
  const execution = { run: 'A', generation: 1, revision: '1', phase: 'started',
    activeCount: 0, detachedCount: 0, pendingCalls: 0, pendingTactics: 0 };
  const frame = { agents, agent, goal, ready: true, blocked: false, execution };
  const calls = [];
  const goals = {
    get: () => ({ ...goal }), disarm: () => { goal.activation = 'disarmed'; },
    edit(_, ref, change) { assert.equal(ref.revision, goal.revision); calls.push('edit');
      Object.assign(goal, change); goal.revision++; return { ...goal }; },
    resume(_, ref) { assert.equal(ref.revision, goal.revision); calls.push('resume');
      goal.activation = 'armed'; goal.revision++; return { ...goal }; },
  };
  const continuation = new AutonomousContinuation({ config: { autonomy: { mode: 'continuous' }, autonomousWake: false } });
  continuation.bind(goal);
  continuation.rest('step-window', { goals, agent }, 0);
  const advice = new CoreGoalAdvice({});
  const tick = (eventWake = false, flush = async () => {}) => continuation.tick({ agent, goals, flush,
    ready: continuationGate({ sessionId, read: () => frame, advice, eventWake }) });
  return { goal, frame, execution, agent, agents, advice, calls, tick, continuation };
}

test('native continuation cannot race an event or outstanding work even with idle wake off', async () => {
  const f = fixture();
  assert.equal(await f.tick(true), false);
  for (const field of ['activeCount','detachedCount','pendingTactics','pendingCalls']) {
    f.execution[field] = 1; assert.equal(await f.tick(), false, field); f.execution[field] = 0;
  }
  for (const field of ['barrier','managedPending','blocked']) {
    f.frame[field] = true; assert.equal(await f.tick(), false, field); f.frame[field] = false;
  }
  for (const queue of Object.values(f.agent.inbox)) {
    queue.push({}); assert.equal(await f.tick(), false); queue.pop();
  }
  f.agents.list = () => [f.agent, { id: 'child', status: 'running' }];
  f.agents.isOwnedBy = id => id === 'child';
  assert.equal(await f.tick(), false);
  f.agents.list = () => [f.agent];
  f.frame.ready = false; assert.equal(await f.tick(), false); f.frame.ready = true;
  f.advice.pendingBody = { requestId: 'unconfirmed' };
  assert.equal(await f.tick(), false);
  assert.deepEqual(f.calls, []);
  f.advice.pendingBody = undefined;
  assert.equal(await f.tick(), true);
  assert.equal(await f.tick(), false);
  assert.deepEqual(f.calls, ['edit', 'resume']);
});

test('an admission invalidated across flush cannot resume even if the updated window was persisted', async () => {
  for (const mutate of [
    f => { f.execution.generation++; }, f => { f.execution.run = 'B'; }, f => { f.execution.revision = '2'; },
    f => { f.agent.inbox.nextTurn.push({}); }, f => { f.frame.ready = false; },
    f => { f.frame.managedPending = true; }, f => { f.agent.session = { id: 'owner' }; },
    f => { f.goal.phase = 'paused'; }, f => { f.execution.pendingCalls = 1; },
  ]) {
    const f = fixture();
    assert.equal(await f.tick(false, async () => mutate(f)), false);
    assert.deepEqual(f.calls, ['edit']);
  }
});

test('an owned disarmed hold can wake on a buffered event, with no synthetic or duplicate goal', async () => {
  const f = fixture();
  f.continuation.hold.notBefore = Date.now() + 60_000;
  assert.equal(await f.tick(), false);
  f.continuation.wake(['mention']);
  assert.equal(await f.tick(), true);
  assert.equal(await f.tick(), false);
  assert.deepEqual(f.calls, ['edit', 'resume']);
});
