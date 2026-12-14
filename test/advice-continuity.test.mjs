import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as sdk from 'agent-mc-world/client';
import { CoreGoalAdvice } from '../src/harness-autonomy.mjs';

function fixture() {
  const advice = new CoreGoalAdvice(sdk);
  const execution = { run: 'first', generation: 1, revision: 'initial', phase: 'started',
    activeCount: 0, detachedCount: 0, pendingCalls: 0, pendingTactics: 0 };
  const goal = { id: 'g', revision: 1, activation: 'armed', phase: 'active' };
  const frame = { execution, goal, ready: true, nowMs: 0 };
  const sample = (nowMs, options) => { frame.nowMs = nowMs; advice.sample(frame, options); };
  const observe = (op, value, requestId) => advice.observe(frame, 'mc_body', { op, requestId }, value);
  sample(0);
  return { advice, frame, execution, sample, observe };
}

function result(status, requestId = 'wire-id', id = 'scope/wire-id') {
  const terminal = status !== 'unknown' && status !== 'accepted';
  return { execution: { kind: 'task', id, terminal, goalCompleted: false, evidence: { requestId, status } },
    data: { requestId, status, terminal, retryAllowed: false } };
}

test('an outstanding write survives missing execution, foreign runs, generation changes and later writes', () => {
  const { advice, frame, execution, sample, observe } = fixture();
  const done = result('completed');
  observe('act', result('unknown'));
  frame.execution = undefined;
  sample(1, { events: [{ execution: done.execution }] });
  frame.execution = { ...execution, run: 'second' };
  sample(2, { events: [{ run: 'second', execution: done.execution }] });
  assert.equal(advice.snapshot(frame).originalRequestId, undefined);
  assert.equal(advice.busy(frame), true);
  assert.equal(observe('result', done, 'wire-id'), false);
  frame.execution = execution;
  execution.generation++;
  observe('act', result('accepted', 'another', 'scope/another'));
  observe('act', done);
  assert.equal(observe('result', done, 'another'), false);
  assert.equal(observe('result', result('completed', 'wire-id', 'foreign/wire-id'), 'wire-id'), false);
  assert.equal(observe('result', result('malformed'), 'wire-id'), false);
  sample(100_000, { events: [{ run: 'second', execution: done.execution }] });
  assert.equal(advice.snapshot(frame).priorBodyRequestId, 'wire-id');
  assert.equal(advice.takeIdleCue(frame), undefined);
  assert.equal(observe('result', done, 'wire-id'), true);
  assert.equal(advice.busy(frame), false);
  assert.equal(advice.snapshot(frame).priorBodyRequestId, undefined);
  assert.equal(observe('result', done, 'wire-id'), false);
});

test('lost MCP acknowledgement stays bound to the original ID through an SDK transport alias', () => {
  for (const op of ['act', 'stop']) {
    const { frame, advice, observe, sample } = fixture();
    const raw = 'first:call-id';
    observe(op, { data: { status: 'unknown', requestId: raw, retryAllowed: false } });
    const done = result('failed');
    observe('act', result('unknown', 'other', 'scope/other'));
    assert.equal(observe('result', done, 'other'), false);
    assert.equal(observe('result', { data: done.data }, raw), false, 'no task identity');
    assert.equal(observe('result', { execution: done.execution }, raw), false, 'no alias evidence');
    assert.equal(observe('result', { ...done, data: { ...done.data, status: 'accepted' } }, raw), false);
    assert.equal(observe('result', { ...done, data: { ...done.data, terminal: false } }, raw), false);
    // stop has no SDK task ticket today. Do not claim acknowledgement on its behalf.
    if (op === 'stop') {
      assert.equal(advice.snapshot(frame).originalRequestId, raw);
      assert.equal(advice.busy(frame), true);
      continue;
    }
    assert.equal(observe('result', result('accepted'), raw), true);
    assert.equal(observe('result', result('completed', 'other', 'scope/other'), raw), false);
    sample(100_000);
    assert.equal(advice.snapshot(frame).originalRequestId, raw);
    assert.equal(advice.takeIdleCue(frame), undefined);
    assert.equal(observe('result', done, raw), true);
    assert.equal(advice.busy(frame), false);
    assert.equal(advice.snapshot(frame).originalRequestId, undefined);
  }
});

test('SDK body ports reconcile the original MCP ID without repeating the action', async t => {
  if (!sdk.createBodyAdapterWorld) return t.skip('Pre-adapter SDK');
  for (const kind of ['mineflayer', 'numen', 'maid']) {
    const { frame, advice } = fixture();
    const raw = 'first:raw-call-1';
    const identity = { kind, bodyId: 'fixture', ownerId: 'fixture', generation: 'gen-1',
      world: { serverId: 'fixture', worldKey: 'world', dimension: 'overworld' },
      scope: { realm: 'fixture', account: 'fixture', agent: kind } };
    let wire, writes = 0, reads = 0;
    const world = sdk.createBodyAdapterWorld({
      kind, identity: () => identity, lifecycle: () => 'ready',
      capabilities: () => ({ kind, protocol: sdk.BODY_PROTOCOL,
        actions: { look: { native: 'look', async: true, args: [] } }, nativeActions: [] }),
      async spawn() {}, async destroy() {}, subscribe: () => () => {},
      async act({ requestId }) { wire = requestId; writes++; throw Error('Acknowledgement lost'); },
      async result(requestId) {
        assert.equal(requestId, wire);
        reads++;
        return { requestId, verb: 'look', status: reads === 1 ? 'accepted' : 'completed',
          terminal: reads !== 1, text: 'original', retryAllowed: false };
      },
    });
    await world.start({});
    try {
      const tool = world.tools().find(tool => tool.name === 'mc_body');
      const act = { op: 'act', verb: 'look' };
      await tool.handler(act, { callId: raw }); // MCP lost the return value.
      assert.notEqual(raw, wire);
      advice.observe(frame, tool.name, act, { data: { requestId: raw, status: 'unknown', retryAllowed: false } });
      const args = { op: 'result', requestId: raw };
      const read = async () => advice.observe(frame, tool.name, args, await tool.handler(args, { callId: 'read' }));
      assert.equal(await read(), true);
      assert.equal(advice.snapshot(frame).originalRequestId, raw);
      assert.equal(await read(), true);
      assert.equal(advice.busy(frame), false);
      assert.equal(writes, 1);
      assert.equal(reads, 2);
    } finally { await world.stop(); }
  }
});

test('a turn boundary leaves a single cue for a later poll, invalidated by actual work or revision change', () => {
  for (const change of [undefined, 'work', 'goal', 'execution']) {
    const { frame, advice, sample } = fixture();
    sample(90_000, { endTurn: true });
    assert.equal(advice.takeIdleCue(frame), undefined);
    if (change === 'work') frame.execution.pendingCalls++;
    if (change === 'goal') frame.goal.revision++;
    if (change === 'execution') frame.execution.revision = 'different';
    sample(91_000);
    assert.equal(advice.takeIdleCue(frame), change ? undefined : 'initial');
    assert.equal(advice.takeIdleCue(frame), undefined);
  }
});

test('a long turn cannot drain the SDK retry delay before the first cue was delivered', () => {
  const { frame, advice, sample } = fixture();
  sample(90_000);
  sample(400_000, { endTurn: true });
  sample(401_000);
  assert.equal(advice.takeIdleCue(frame), 'initial');
  sample(402_000);
  assert.equal(advice.takeIdleCue(frame), undefined);
  sample(580_999);
  assert.equal(advice.takeIdleCue(frame), undefined);
  sample(581_000);
  assert.equal(advice.takeIdleCue(frame), 'retry');
  sample(900_000);
  assert.equal(advice.takeIdleCue(frame), undefined);
});
