import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { Context } from '@deepseek-ai/cordis';
import llm, { LlmAdapter, createUserMessage } from '@deepseek-ai/dsh-llm';
import { AutonomousContinuation, CoreGoalAdvice } from '../src/harness-autonomy.mjs';

const sessionId = 'notice-owner';
const directed = (id = 'request-a', text = 'Check whether a reply is still timely.') => createUserMessage({
  source: { kind: 'mc-harness', form: 'notice', summary: 'Operator request ' + id },
  content: [{ type: 'text', text }],
});
const receiptState = () => ({ run: 'one', generation: 1, phase: 'started', revision: 'current',
  activeCount: 0, detachedCount: 0, pendingCalls: 0, pendingTactics: 0 });
const controller = () => new AutonomousContinuation({ config: { autonomy: { mode: 'continuous', stepWindow: 2 } } });

test('native DSH claims an operator steer on the last allowed step and admits one extra decision in that turn',
  { timeout: 10_000 }, async () => {
    const ctx = new Context(), continuation = controller(), advice = new CoreGoalAdvice({});
    const notice = directed(), extra = directed('request-b', 'Do not keep the turn open.');
    const requests = [], boundaries = [], claims = [];
    let agent;
    try {
      await ctx.plugin(llm).await();
      for (const name of ['dsh-session', 'dsh-session-projection', 'dsh-system-prompt', 'dsh-tools',
        'dsh-agent', 'dsh-agent-loop', 'dsh-goal', 'dsh-goal-round-driver']) {
        const plugin = await import('@deepseek-ai/' + name);
        await ctx.plugin(plugin.default ?? plugin, { agents: [] }).await();
      }
      ctx.llm.registerAdapter(['fixture'], new class extends LlmAdapter {
        async *stream(options) {
          requests.push(options.messages.map(message => message.id));
          if (requests.length === 1) agent.steer(directed('earlier'));
          if (requests.length === 2) agent.steer(notice);
          if (requests.length === 3) agent.steer(extra);
          if (requests.length > 3) throw Error('Unbounded admission');
          const text = 'Decision ' + requests.length;
          yield { type: 'block-start', index: 0, blockType: 'text' };
          yield { type: 'text-delta', index: 0, text };
          yield { type: 'block-end', index: 0, block: { type: 'text', text } };
          yield { type: 'finish', reason: { kind: 'stop' } };
        }
      }());
      ctx.on('agent/inbox/claimed', payload => claims.push(payload.message.id));
      ctx.on('agent/pre-step', async (payload, next) => {
        const goal = ctx.goals.get(agent);
        continuation.bindArmed(goal);
        const ports = { agent, goals: ctx.goals, sessionId, advice, read: () => ({
          agent, agents: ctx.agents, goal: ctx.goals.get(agent), execution: receiptState(), ready: true,
        }) };
        const gate = continuation.noticeBoundary(payload, ports);
        boundaries.push({ step: payload.step, turn: payload.turn, ids: payload.messages.map(m => m.id), extension: !!gate });
        if (!(gate ? gate() : continuation.beforeStep(payload.turn, ports))) return { kind: 'reject' };
        const decision = await next();
        if (decision.kind === 'enter') {
          if (gate && !gate()) return { kind: 'reject' };
          continuation.admitted(payload.turn);
        }
        return decision;
      });
      agent = await ctx.agentLoop.create(sessionId, { provider: 'fixture', model: 'fixture', maxTokens: 500 });
      const goal = ctx.goals.create(agent, { objective: 'Respond to the owner when authorized.', maxGoalRounds: 5 });
      await setImmediate();
      await agent.whenIdle();
      assert.deepEqual(boundaries.map(row => [row.step, row.extension]), [[1, false], [2, false], [3, true], [4, false]]);
      assert.equal(new Set(boundaries.map(row => row.turn)).size, 1);
      assert.deepEqual(boundaries[2].ids, [notice.id]);
      assert.deepEqual(claims.slice(-2), [notice.id, extra.id]);
      assert.equal(requests.length, 3);
      assert.ok(requests[2].includes(notice.id));
      const committed = agent.session.log.filter(event => event.type === 'user/message').map(event => event.data.id);
      assert.equal(committed.filter(id => id === notice.id).length, 1);
      assert.equal(committed.includes(extra.id), false);
      assert.equal(agent.inbox.nextStep.length, 0);
      assert.equal(continuation.hold.reason, 'step-window');
      assert.equal(ctx.goals.get(agent).id, goal.id);
      assert.equal(ctx.goals.get(agent).roundsStarted, 1);
      assert.equal(ctx.goals.get(agent).activation, 'disarmed');
    } finally { await ctx.fiber.dispose(); }
  });

function fixture() {
  const agent = { id: sessionId, status: 'running', session: { id: sessionId }, inbox: { nextStep: [], nextTurn: [] } };
  const agents = { get: () => agent, roots: () => [agent], list: () => [agent], isOwnedBy: () => false };
  const goal = { id: 'goal', revision: 1, phase: 'active', activation: 'armed' };
  const goals = { get: () => ({ ...goal }), disarm: () => { goal.activation = 'disarmed'; } };
  const continuation = controller(), advice = new CoreGoalAdvice({});
  continuation.bind(goal); continuation.admitted(7); continuation.admitted(7);
  const frame = { agent, agents, goal, execution: receiptState(), ready: true };
  const abort = new AbortController();
  const payload = { agent, turn: 7, step: 3, signal: abort.signal, messages: [directed()] };
  const ports = { goals, agent, sessionId, advice, read: () => frame };
  return { agent, goal, continuation, advice, frame, abort, payload, ports,
    gate: () => continuation.noticeBoundary(payload, ports) };
}

test('chat or event text cannot claim an operator step and the same turn cannot receive two extensions', () => {
  for (const change of [
    m => { m.source = { kind: 'user' }; }, m => { m.source.summary = 'Minecraft events'; },
    m => { m.source.kind = 'mc-autonomy'; }, m => { m.source.form = 'snapshot'; },
    m => { m.source.summary = 'Operator request '; }, m => { m.id = ''; }, m => { m.content = []; },
  ]) {
    const f = fixture(), message = structuredClone(directed('legit', 'Operator request request-a'));
    change(message);
    f.payload.messages = [message];
    assert.equal(f.gate(), undefined);
    assert.equal(f.continuation.beforeStep(7, f.ports), false);
  }
  const f = fixture();
  f.payload.messages.push(directed('request-b'));
  assert.equal(f.gate(), undefined);
  f.payload.messages.pop();
  assert.equal(f.gate()(), true);
  f.continuation.admitted(7);
  f.payload.step++;
  assert.equal(f.gate(), undefined);
  assert.equal(f.continuation.beforeStep(7, f.ports), false);
});

test('the claimed step rechecks the live owner, original goal, connection and in-flight work after awaits', () => {
  for (const change of [
    f => f.abort.abort(), f => { f.goal.phase = 'paused'; }, f => { f.goal.activation = 'disarmed'; },
    f => { f.goal.id = 'another'; }, f => { f.goal.revision++; }, f => { f.frame.ready = false; },
    f => { f.frame.blocked = true; }, f => { f.frame.agents.get = () => ({}); },
    f => { f.frame.agents.list = () => [{ id: 'child', status: 'running' }]; f.frame.agents.isOwnedBy = () => true; },
    f => { f.agent.inbox.nextTurn.push({}); }, f => { f.agent.inbox.nextStep.push({}); },
    f => { f.frame.managedPending = true; }, f => { f.frame.barrier = 'write'; },
    f => { f.advice.pendingBody = { requestId: 'original', unknown: true }; },
    f => { f.frame.execution.generation++; }, f => { f.frame.execution.revision = 'changed'; },
    ...['activeCount', 'detachedCount', 'pendingCalls', 'pendingTactics'].map(key => f => { f.frame.execution[key]++; }),
  ]) {
    const f = fixture(), gate = f.gate();
    assert.equal(gate(), true);
    change(f);
    assert.equal(gate(), false, String(change));
    assert.equal(f.continuation.steps, 2);
    if (f.abort.signal.aborted || f.goal.phase === 'paused' || f.goal.id !== 'goal' || f.goal.revision !== 1)
      assert.equal(f.continuation.hold, null);
  }
});
