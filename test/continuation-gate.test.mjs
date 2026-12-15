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


// When the DSH round driver races a host disarm it restores the generated
// context (and only that context) to next-step, without entering the round.
const returnedSnapshot = () => ({
  id: 'e2810517-18f6-47e5-a7e1-2c34eefbcdc5', role: 'user',
  source: {kind: 'runtime-context', form: 'snapshot',
    sections: ['minecraft:autonomy','minecraft:fact-updates','minecraft:events','minecraft:retry-evidence',
      'minecraft:method-progress','minecraft:host-policy','minecraft:plan-review'].map(name => ({name}))},
  content: [{ type: 'text', text: 'runtime snapshot' }],
});
function held() {
  const f = fixture();
  f.frame.ownedHold = f.continuation.hold;
  f.frame.ownedHold.reason = 'noop';
  f.agent.inbox.nextStep.push(returnedSnapshot());
  return f;
}
test('a single DSH-restored snapshot cannot deadlock an owned rest, including a durable extension', async () => {
  for (const limited of [false,true]) {
    const f = held();
    if (!limited) f.goal.roundsStarted = 25;
    const prior = structuredClone(f.agent.inbox);
    assert.equal(await f.tick(), true);
    assert.deepEqual(f.calls, limited ? ['edit','resume'] : ['resume']);
    assert.deepEqual(f.agent.inbox, prior, 'only DSH may claim the restored input');
    assert.equal(await f.tick(), false);
  }
});
test('queued human input, wrong owner, pause, work or another restored context cannot authorize a resume', async () => {
  for (const mutate of [
    f => { f.frame.ownedHold = null; }, f => { f.goal.revision++; },
    f => { f.goal.phase = 'paused'; }, f => { f.frame.ready = false; },
    f => { f.agent.inbox.nextStep.push(returnedSnapshot()); },
    f => { f.agent.inbox.nextStep[0].source.kind = 'mc-harness'; },
    f => { f.agent.inbox.nextStep[0].source.sections = []; },
    f => { f.agent.inbox.nextStep[0].source.sections.push({name:'other:context'}); },
    f => { f.agent.inbox.nextStep[0].content.push({type:'image'}); },
    f => { f.agent.inbox.nextTurn.push({role:'user'}); },
    f => { f.execution.activeCount = 1; }, f => { f.advice.pendingBody = {requestId:'unknown'}; },
    f => { f.frame.facts = {decisionStability:{guards:{nativePending:true}}}; },
  ]) {
    const f = held(); mutate(f);
    assert.equal(await f.tick(), false);
    assert.deepEqual(f.calls, []);
  }
  const f = held();
  assert.equal(await f.tick(false, async () => f.agent.inbox.nextStep.push({role:'user'})), false);
  assert.deepEqual(f.calls, ['edit']);
});
