import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createManagedGoalDelivery, createManagedGoalOptions } from '../src/harness-managed-goals.mjs';

test('managed goals use the configured DSH provider without manufacturing a verifier', async () => {
  const calls = [];
  const controller = new AbortController();
  const options = createManagedGoalOptions({
    llm: { async *stream(request) {
      calls.push(request);
      yield { type: 'reasoning-delta', text: 'omitted from the answer' };
      yield { type: 'text-delta', text: '{"type":"call","tool":"mc_observe","args":{}}' };
      yield { type: 'finish', reason: { kind: 'stop' } };
    } },
    route: { provider: 'fixture-provider', model: 'fixture-model', maxTokens: 400, reasoningEffort: 'low' },
    sessionId: 'native-owner', tools: ['mc_observe'], signal: controller.signal,
  });
  assert.equal(options.verify, undefined);
  assert.equal(options.signal, controller.signal);
  assert.deepEqual(options.tools, ['mc_observe']);
  const input = { goal: '观察附近的树', tools: [], facts: '{}', recent: [] };
  assert.deepEqual(await options.decide(input, controller.signal), { type: 'call', tool: 'mc_observe', args: {} });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].provider, 'fixture-provider');
  assert.equal(calls[0].model, 'fixture-model');
  assert.equal(calls[0].reasoningEffort, 'low');
  assert.equal(calls[0].sessionId, 'minecraft-task:native-owner');
  assert.deepEqual(JSON.parse(calls[0].messages[0].content[0].text), input);
  controller.abort();
  await assert.rejects(options.decide(input, controller.signal), { name: 'AbortError' });
  assert.equal(calls.length, 1);

  const incomplete = createManagedGoalOptions({
    llm: { async *stream() { yield { type: 'text-delta', text: '{"type":"finish","summary":"looks done"}' }; } },
    route: {}, sessionId: 'native-owner',
  });
  await assert.rejects(incomplete.decide(input, new AbortController().signal), /stream ended early/);
});

test('embedded delivery wakes only its owner, keeps original receipts and leaves the shared MCP client open', { timeout: 5000 }, async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'dsh-onboarding-goals-'));
  const notice = Promise.withResolvers();
  const progress = Promise.withResolvers();
  const finish = Promise.withResolvers();
  const owner = { session: { id: 'owner', seq: 0 },
    followup: value => notice.resolve(value.content[0].text),
    inject: value => progress.resolve(value.content[0].text) };
  const run = 'body-run';
  const starts = [];
  let id, status, definitions, closed = 0;
  const page = (events, nextCursor) => ({ run, events, nextCursor, latestCursor: nextCursor });
  const result = data => ({ structuredContent: { data } });
  const client = {
    async callTool({ name, arguments: args }, _schema, options) {
      if (name === 'mc_task_agent' && args.action === 'start') {
        id = args.id;
        assert.equal(args.run, run);
        starts.push(args);
        if (starts.length === 1) return { isError: true, structuredContent: { failed: true,
          text: 'Minecraft body is not ready. No task was created. Retry after the connection is ready.' } };
        return result({ id, run, status: 'running', result: null });
      }
      if (name === 'mc_task_agent' && args.action === 'wait') return result(await finish.promise);
      if (name === 'mc_events' && args.after === undefined) return result(page([], 10));
      if (name === 'mc_events' && args.after === 10) return result(page([
        { type: 'minecraft.chat', text: 'ordinary event goes through the existing host inbox', run, cursor: 11 },
        { type: 'minecraft.task_agent.progress', text: 'task progress', run, cursor: 12, meta: { taskId: id, bodyRun: run } },
      ], 12));
      if (name === 'mc_events') {
        if (args.waitMs) await delay(10_000, undefined, { signal: options.signal });
        return result(page([], 12));
      }
      throw Error('Unexpected embedded MCP fixture call');
    },
    async close() { closed++; },
  };
  const embedded = createManagedGoalDelivery({
    ctx: { sessions: { async flush() {} }, get: () => undefined, logger: () => ({ warn: () => {} }) },
    client, runtime: { toolPrefix: 'mc', journal: { scope: 'server-and-account' } }, dataDir, sessionId: 'owner',
    tools: [
      { name: 'mc_task_agent', inputSchema: { properties: { action: { enum: ['start', 'wait', 'status', 'cancel'] } } } },
      { name: 'mc_events' },
    ],
  });
  try {
    embedded.register({ tools: { register: definition => { definitions = definition; } } });
    assert.equal(definitions.name, 'minecraft_task');
    const args = { action: 'start', goal: '找树', requestKey: 'fixture-1' };
    const signal = new AbortController().signal;
    assert.throws(() => definitions.execute(args, { signal, agent: { session: { id: 'other' } } }), /configured game session/);
    const accepted = await definitions.execute(args, { signal, agent: owner });
    assert.equal(accepted.status, 'running');
    assert.equal(starts.length, 2);
    assert.deepEqual(starts[0], starts[1]);
    const detail = await progress.promise;
    assert.match(detail, /task progress/);
    assert.doesNotMatch(detail, /ordinary event/);
    status = { id, run, status: 'reported', result: { id, run, status: 'reported', summary: 'Model account',
      steps: [{ requestId: 'native-step-1', execution: { id: 'original-move', terminal: true } }] } };
    finish.resolve(status);
    const terminal = await notice.promise;
    assert.match(terminal, /"status":"reported"/);
    assert.match(terminal, /"id":"original-move"/);
  } finally {
    finish.resolve(status);
    await embedded.close();
    await rm(dataDir, { recursive: true, force: true });
  }
  assert.equal(closed, 0);
});
