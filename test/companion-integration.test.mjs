import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ChatGuard, companionOptions } from '../src/harness-budget.mjs';
import { HarnessBridge, PROTOCOL } from '../src/harness-bridge.mjs';

// The host supplies capabilities only. It must never schedule or rank a turn.
const sdk = { companionTurn() { assert.fail('The runtime owns companion guidance'); } };
const autonomy = { mode: 'continuous', companions: ['Alex', 'Sam', 'Alex'] };

test('no implicit companions, no bounded opt-in, and old SDKs get no new option', () => {
  for (const config of [{}, { autonomousWake: true }, { autonomy: { mode: 'continuous' } },
    { autonomy: { companions: ['Alex'] } }, { autonomy: { ...autonomy, mode: 'bounded' } },
    { autonomy: { ...autonomy, companions: [] } }]) assert.deepEqual(companionOptions(config, sdk), {});
  assert.deepEqual(companionOptions({ autonomy }, {}), {});
  for (const companions of ['Alex', null, ['Alex', ''], ['*'], [' Alex'], ['Alex', 7]])
    assert.throws(() => companionOptions({ autonomy: { ...autonomy, companions } }, sdk), /companions/);
});

test('both game prefixes respect the existing tool filter and public chat restriction', () => {
  for (const [serverPack, prefix] of [['none', 'mc'], ['qiandengji', 'mymc']]) {
    const options = override => companionOptions({ autonomy, serverPack, ...override }, sdk);
    const expected = { allowedPeers: ['Alex', 'Sam'], canSpeak: true, canWalk: true, range: 6 };
    assert.deepEqual(options(), { companions: expected });
    assert.deepEqual(options({ minecraft: { serverSafety: { publicChat: false } } }),
      { companions: { ...expected, canSpeak: false } });
    assert.deepEqual(options({ tools: { exclude: [prefix + '_chat'] } }),
      { companions: { ...expected, canSpeak: false } });
    assert.deepEqual(options({ tools: { exclude: [prefix + '_do'] } }),
      { companions: { ...expected, canWalk: false } });
    assert.deepEqual(options({ tools: { exclude: [prefix + '_chat', prefix + '_do'] } }), {});
  }
});

const line = { text: 'test', replyToMessageId: 'message-1' };
const guard = () => new ChatGuard({ maxPublicLines: 1, minIntervalMs: 30000 }, () => 1);
const rejection = { protocol: 'agent-mc/chat-delivery/v1', status: 'rejected', dispatchStarted: false };
const response = receipt => ({ isError: true, structuredContent: { meta: { chatDelivery: receipt } } });

test('a proven pre-dispatch rejection releases the reservation and the cooldown', async () => {
  const chat = guard();
  await chat.dispatch('mc_chat', line, async () => response(rejection));
  assert.equal(chat.sent, 0);
  assert.equal(chat.check('mc_chat', line), null);
});

test('unknown sends and unverified errors keep the budget, including legacy errors', async () => {
  for (const receipt of [undefined, { ...rejection, protocol: 'other' }, { ...rejection, status: 'sent' },
    { ...rejection, status: 'unknown' }, { ...rejection, dispatchStarted: true }]) {
    const chat = guard();
    await chat.dispatch('mymc_chat', line, async () => response(receipt));
    assert.equal(chat.sent, 1);
    assert.ok(chat.check('mc_chat', line));
  }
  const chat = guard();
  await assert.rejects(chat.dispatch('mc_chat', line, async () => { throw Error('cancelled'); }), /cancelled/);
  assert.equal(chat.sent, 1);
});

test('a lost public chat acknowledgement preserves the original MCP ID without retrying', async () => {
  for (const [name, args] of [['mc_chat', line], ['mymc_chat', line],
    ['mc_do', { steps: [{ skill: 'chat', text: line.text }] }], ['mc_body', { op: 'act', verb: 'chat' }]]) {
    const calls = [], chat = guard();
    const bridge = new HarnessBridge({ journal: { run: 'run' } }, {
      async callTool(params) { calls.push(params._meta[PROTOCOL].requestId); throw Error('lost acknowledgement'); },
    });
    const invoke = () => chat.dispatch(name, args, () => bridge.call(name, args, { id: 'call-7' }));
    assert.deepEqual((await invoke()).structuredContent.data,
      { requestId: 'run:call-7', status: 'unknown', retryAllowed: false });
    assert.equal((await invoke()).structuredContent.chatLimited, true);
    assert.deepEqual(calls, ['run:call-7']);
  }
});

test('non-chat reads and cancellation keep native exception semantics', async () => {
  const bridge = new HarnessBridge({ journal: { run: 'run' } }, {
    async callTool() { throw Error('interrupted'); },
  });
  await assert.rejects(bridge.call('mc_observe', {}, { id: 'read' }), /interrupted/);
  await assert.rejects(bridge.call('mc_chat', line, { id: 'cancel', signal: AbortSignal.abort() }), /interrupted/);
});
