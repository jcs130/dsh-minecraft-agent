import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import * as sdk from 'agent-mc-world/client';
import { createMinecraftMcpServer } from 'agent-mc-world/mcp';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ChatGuard } from '../src/harness-budget.mjs';
import { mountFixtureToolExecution } from './fixtures/dsh-tool-execution.mjs';
import { configuredBody, minecraftPlanningGuidance } from '../src/harness-composition.mjs';
import { HarnessBridge, nativeToolContext } from '../src/harness-bridge.mjs';
import { CoreGoalAdvice } from '../src/harness-autonomy.mjs';
import { createManagedGoalDelivery, createManagedGoalOptions, managedVerification } from '../src/harness-managed-goals.mjs';

test('one trusted body per profile, isolated by kind, server and body, without implicit fallback', () => {
  const config = { dataDir: 'profile' }, adapter = { kind: 'numen' };
  const binding = { adapter, bodyId: 'companion/1', serverId: 'realm' };
  const standard = configuredBody(config), injected = configuredBody(config, binding);
  const world = {};
  const client = { MinecraftAgentClient: class { constructor(...args) { this.args = args; } },
    createBodyAdapterWorld(value, identity) {
      assert.equal(value, adapter);
      assert.deepEqual(identity, { bodyId: binding.bodyId, serverId: binding.serverId });
      return world;
    } };
  const options = { cfg: {} };
  assert.deepEqual(standard.create(client, options).args, [options]);
  assert.deepEqual(injected.create(client, options).args, [options, world]);
  assert.throws(() => injected.create({}, options), /no body adapter support/);
  assert.throws(() => configuredBody({ ...config, minecraft: { bodyAdapter: 'module.mjs' } }), /trusted/);
  assert.throws(() => configuredBody({ ...config, serverPack: 'qiandengji' }, binding), /server pack/);
  assert.throws(() => configuredBody(config, { adapter }), /bodyId/);
  assert.equal(standard.dataDir, resolve(config.dataDir));
  const dirs = [standard, injected, ...[{ adapter: { kind: 'maid' } }, { bodyId: 'companion/2' }, { serverId: 'another' }]
    .map(changes => configuredBody(config, { ...binding, ...changes }))].map(body => body.dataDir);
  assert.equal(new Set(dirs).size, 5);
  const release = injected.reserve();
  try { assert.throws(() => standard.reserve(), /already has a body/); } finally { release(); }
  standard.reserve()();
  assert.match(minecraftPlanningGuidance([{ name: 'mc_body' }]), /mc_body.*result/);
  const chat = new ChatGuard({ maxPublicLines: 1 });
  assert.equal(chat.check('mc_body', { op: 'act', verb: 'chat' }), null);
  assert.ok(chat.check('mc_body', { op: 'act', verb: 'chat' }));
});

test('injected bodies wait for SDK readiness without requiring an operator console', async () => {
  const config = { dataDir: 'profile' };
  const body = configuredBody(config, { adapter: { kind: 'maid' }, bodyId: 'fixture', serverId: 'test' });
  let connection;
  const runtime = { status: () => ({ connection }), operatorState: () => assert.fail('No console on this body') };
  assert.equal(await body.ready(runtime), false);
  connection = { ready: false };
  assert.equal(await body.ready(runtime), false);
  connection = { ready: true };
  assert.equal(await body.ready(runtime), true);
  const standard = configuredBody(config);
  for (const ready of [false, true]) {
    assert.equal(await standard.ready({ status: () => ({ connection: { ready: !ready } }),
      operatorState: async () => ({ connection: { connection: { ready } } }) }), ready);
  }
});

test('older SDK never upgrades an unchecked model report to verified completion', () => {
  assert.deepEqual(managedVerification({ createMinecraftTaskVerifier() { assert.fail('unsafe verifier'); } }, {}), {});
});

test('trusted plugin entry mounts the injected body in a native DSH session and releases it', { timeout: 12000 }, async t => {
  if (!sdk.createBodyAdapterWorld) return t.skip('Pre-adapter SDK');
  const { applyWithBody, inject } = await import('../src/mc-harness.mjs');
  const [{ Context }, llm, persistence, ...services] = await Promise.all([
    'cordis', 'dsh-llm', 'dsh-session-persistence-jsonl', 'dsh-session', 'dsh-session-projection',
    'dsh-system-prompt', 'dsh-tools', 'dsh-agent', 'dsh-agent-loop', 'dsh-token-meter', 'dsh-session-query', 'dsh-goal',
  ].map(name => import('@deepseek-ai/' + name)));
  const ctx = new Context();
  const dataDir = await mkdtemp(join(tmpdir(), 'dsh-apply-body-'));
  const configFile = join(dataDir, 'agent.json'), personaFile = join(dataDir, 'persona.txt');
  const config = { enabled: true, dataDir, personaFile, name: 'Companion', provider: 'fixture', model: 'fixture',
    serverPack: 'none', handleSignals: false, minecraft: { host: 'fixture.invalid', username: 'AdapterQA' } };
  let spawned = 0, destroyed = 0, hear, detached = 0;
  const heard = [], phrase = 'Companion greeting from the fixture';
  const bodyId = 'numen-1', serverId = 'fixture';
  const adapter = {
    kind: 'numen', lifecycle: () => 'ready',
    hearing: { subscribe(fn) { hear = fn; return () => { detached++; }; } },
    identity: () => ({ kind: 'numen', bodyId, ownerId: 'owner', generation: 'gen-1', world: { serverId, worldKey: 'test:town' },
      scope: { realm: serverId, account: 'owner', agent: bodyId } }),
    capabilities: () => ({ kind: 'numen', protocol: sdk.BODY_PROTOCOL, actions: {}, nativeActions: [] }),
    async spawn() { spawned++; }, async destroy() { destroyed++; }, subscribe: () => () => {},
    async snapshot() { return { sampledAt: new Date().toISOString(), lifeState: 'alive', health: 20, food: 20 }; },
  };
  try {
    await writeFile(personaFile, 'Fixture');
    await writeFile(configFile, JSON.stringify(config));
    await ctx.plugin(llm.default).await();
    await ctx.plugin(persistence, { root: join(dataDir, 'sessions'), compression: 'none' }).await();
    for (const [index, service] of services.entries())
      await ctx.plugin(service.default, index === 5 ? { agents: [] } : {}).await();
    const execution = await mountFixtureToolExecution(ctx, createRequire(import.meta.url).resolve);
    ctx.llm.registerAdapter(['fixture'], new class extends llm.LlmAdapter {
      async resolveModel(provider, id) { return { provider, id, name: id, context: { contextWindow: 131072 } }; }
      async *stream(options) {
        heard.push(JSON.stringify(options.messages).includes(phrase));
        const text = 'Received.';
        yield { type: 'block-start', index: 0, blockType: 'text' };
        yield { type: 'text-delta', index: 0, text };
        yield { type: 'block-end', index: 0, block: { type: 'text', text } };
        yield { type: 'finish', reason: { kind: 'stop' } };
      }
    }());
    const handle = ctx.plugin({ name: 'minecraft-companion', inject,
      apply: scoped => applyWithBody(scoped, { configFile, bodyId, serverId }, adapter) });
    await handle.await();
    const body = configuredBody(config, { adapter, bodyId, serverId });
    const sessionId = await readFile(join(body.dataDir, 'session-id.txt'), 'utf8');
    assert.equal(ctx.agents.get(sessionId).session.id, sessionId);
    const catalog = await execution.execute({ agent: ctx.agents.get(sessionId), signal: AbortSignal.timeout(3000),
      name: 'mc_body', arguments: { op: 'catalog' }, callId: 'native-catalog' });
    assert.equal(catalog.isError, false, JSON.stringify(catalog.content));
    assert.match(catalog.content[0].text, /agent-mc-body/);
    assert.equal(spawned, 1);
    if (sdk.createBodyHearing) {
      assert.match(catalog.content[0].text, /nearby-voice/);
      const row = { source: 'server-transcript', channel: 'nearby-voice', serverId, listenerId: bodyId,
        worldKey: 'test:town', generation: 'gen-1', speaker: 'Guest', speakerId: 'speaker-1',
        utteranceId: 'voice-1', observedAt: Date.now(), text: phrase };
      hear(row);
      hear(row);
      for (let n = 0; n < 120 && !heard.length; n++) await delay(50);
      assert.deepEqual(heard, [true], 'A nearby transcript must reach the model once without an operator console');
    }
    await handle.dispose();
    assert.equal(destroyed, 1);
    if (sdk.createBodyHearing) assert.equal(detached, 1);
    configuredBody(config).reserve()();
  } finally {
    await ctx.fiber.dispose();
    await rm(dataDir, { recursive: true, force: true, maxRetries: 5 });
  }
});

for (const kind of ['mineflayer', 'numen', 'maid']) {
test('DSH and MCP verify a ' + kind + ' fixture snapshot, leaving unchecked finishes reported', { timeout: 15000 }, async t => {
  if (!sdk.createBodyAdapterWorld) return t.skip('Pre-adapter SDK');
  const root = await mkdtemp(join(tmpdir(), 'dsh-body-sdk-'));
  const identity = { kind, bodyId: kind + '-1', ownerId: 'owner', generation: 'gen-1',
    world: { serverId: 'fixture', worldKey: 'world', dimension: 'overworld' },
    scope: { realm: 'fixture', account: 'owner', agent: kind } };
  let spawned = 0, destroyed = 0, actions = 0, original, decisions = 0;
  const reads = [];
  const adapter = {
    kind: identity.kind, identity: () => identity, lifecycle: () => 'ready',
    capabilities: () => ({ kind: identity.kind, protocol: sdk.BODY_PROTOCOL,
      actions: { look: { native: 'look', async: true, args: [] } }, nativeActions: [] }),
    async spawn() { spawned++; }, async destroy() { destroyed++; }, subscribe: () => () => {},
    async act({ requestId }) { actions++; original = requestId; throw Error('Acknowledgement lost'); },
    async result(requestId) {
      assert.equal(requestId, original);
      reads.push(requestId);
      return { requestId, verb: 'look', status: 'completed', terminal: true, text: 'original', retryAllowed: false };
    },
    async snapshot() { return { sampledAt: new Date().toISOString(), position: { x: 1, y: 65, z: 0 },
      inventory: { oak_log: 2 }, health: 20, food: 20, dimension: 'overworld', lifeState: 'alive' }; },
  };
  const body = configuredBody({ dataDir: root }, { adapter, bodyId: identity.bodyId, serverId: identity.world.serverId });
  const runtime = body.create(sdk, { dataDir: join(body.dataDir, 'body'), log: sdk.nullLogger(),
    cfg: { ...structuredClone(sdk.MINECRAFT_CLIENT_DEFAULTS), enabled: true, host: 'fixture.invalid', username: 'AdapterQA' } });
  const verification = managedVerification(sdk, runtime);
  const taskAgent = createManagedGoalOptions({ ...verification, sessionId: 'owner', route: { model: 'main' },
    tools: ['mc_body'], llm: { async *stream({ model, messages, signal }) {
      assert.equal(model, 'main');
      const input = JSON.parse(messages[0].content[0].text);
      if (input.goal === 'hold') await delay(10_000, undefined, { signal });
      const decision = input.goal === 'look once' && ++decisions === 1
        ? { type: 'call', tool: 'mc_body', args: { op: 'act', verb: 'look' } }
        : { type: input.verificationFailed ? 'blocked' : 'finish', summary: 'model report' };
      yield { type: 'text-delta', text: JSON.stringify(decision) };
      yield { type: 'finish', reason: { kind: 'stop' } };
    } } });
  const server = createMinecraftMcpServer(runtime, 'dsh-fixture', { turnOwnership: 'host', taskAgent, catalog: 'compact' });
  const client = new Client({ name: 'dsh-fixture', version: '1' });
  const [left, right] = InMemoryTransport.createLinkedPair();
  let delivery, tool;
  try {
    await server.connect(left);
    await client.connect(right);
    const { tools } = await client.listTools();
    assert.ok(tools.some(t => t.name === 'mc_body'));
    assert.ok(!tools.some(t => t.name === 'mc_do'));
    delivery = createManagedGoalDelivery({ ...verification, runtime, tools, dataDir: body.dataDir, sessionId: 'owner', client,
      ctx: { get: () => undefined, sessions: { async flush() {} }, logger: () => ({ warn() {} }) } });
    delivery.register({ tools: { register(value) { tool = value; } } });
    assert.equal(tool.parameters.properties.doneChecks.maxItems, 8);
    await runtime.connect();
    for (const [count, expected] of [[2, 'completed'], [0, 'reported'], [3, 'blocked'], [null, 'cancelled']]) {
      const notice = Promise.withResolvers();
      const agent = { session: { id: 'owner', seq: 0 }, inject() {}, followup(message) { notice.resolve(message); } };
      const exec = { agent, callId: 'call-' + count };
      const { id } = await tool.execute({ action: 'start', goal: count === null ? 'hold' : '核对背包中的原木',
        ...(count ? { doneChecks: [{ kind: 'inventory_at_least', item: 'oak_log', count }] } : {}) }, exec);
      if (expected === 'cancelled') await tool.execute({ action: 'cancel', id }, exec);
      await notice.promise;
      const snapshot = await tool.execute({ action: 'status', id }, exec);
      assert.equal(snapshot.status, expected, JSON.stringify(snapshot));
      if (expected === 'completed') assert.equal(snapshot.result.evidence.observations.verifiedBy, 'done_checks');
      else assert.notEqual((await tool.execute({ action: 'reconcile', id }, exec)).status, 'completed');
    }
    assert.equal(actions, 0);
    const bridge = new HarnessBridge(runtime, client);
    await bridge.enter('owner', 1, 1);
    const call = (callId, args) => bridge.call('mc_body', args,
      nativeToolContext({ callId, signal: AbortSignal.timeout(3000), concludeTurn() {} }));
    const act = { op: 'act', verb: 'look' };
    const callId = 'call-' + 'A'.repeat(80);
    const [first, repeat] = await Promise.all([call(callId, act), call(callId, act)]);
    const submission = first.structuredContent;
    assert.equal(submission.data.status, 'unknown', JSON.stringify(first));
    assert.equal(submission.control.requestId, runtime.journal.run + ':' + callId);
    assert.equal(submission.execution.terminal, false);
    assert.equal(submission.execution.goalCompleted, false);
    assert.equal(submission.data.requestId, original);
    assert.deepEqual(repeat.structuredContent, submission);
    assert.equal(actions, 1);
    const mismatch = await call(callId, { ...act, args: { changed: true } });
    assert.equal(mismatch.isError, true);
    const blocked = await call('other', act);
    assert.equal(blocked.isError, true);
    assert.equal(actions, 1);
    const settled = await call('read-original', { op: 'result', requestId: submission.control.requestId });
    assert.equal(settled.structuredContent.data.status, 'completed', JSON.stringify(settled));
    assert.equal(settled.structuredContent.execution.kind, submission.execution.kind);
    assert.equal(settled.structuredContent.execution.id, submission.execution.id);
    assert.equal(settled.structuredContent.execution.goalCompleted, false);
    assert.equal((await call('read-transport', { op: 'result', requestId: original })).structuredContent.data.status, 'completed');
    assert.equal(actions, 1);
    await bridge.ended('owner', 1);

    // A delegated task uses the same connection and the one SDK worker. A lost
    // acknowledgement is resolved by lookup; a repeated start is a status read.
    const notice = Promise.withResolvers(), directId = original;
    const agent = { session: { id: 'owner', seq: 0 }, inject() {}, followup(message) { notice.resolve(message); } };
    const exec = { agent, callId: 'delegated' };
    const ticket = { action: 'start', requestKey: 'once', goal: 'look once' };
    const { id } = await tool.execute(ticket, exec);
    await notice.promise;
    const replay = await tool.execute(ticket, { ...exec, callId: 'another-rpc' });
    assert.equal(replay.id, id);
    assert.equal(replay.status, 'reported');
    assert.equal(replay.result.evidence, undefined);
    assert.equal((await tool.execute({ action: 'reconcile', id }, exec)).status, 'reported');
    assert.notEqual(original, directId);
    assert.ok(reads.includes(original));
    assert.equal(decisions, 2);
    assert.equal(actions, 2);
  } finally {
    await delivery?.close();
    await client.close();
    await server.close();
    await runtime.disconnect();
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
  assert.deepEqual([spawned, destroyed, actions], [1, 1, 2]);
});
}

test('strict checks survive MCP retries, key conflicts, restart and original-ID status, cancel and reconcile',
  { timeout: 5000 }, async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'dsh-body-task-'));
    const calls = [], run = 'first-run', agent = { session: { id: 'owner', seq: 0 } };
    const validateDoneChecks = sdk.validateMinecraftDoneChecks ?? (checks => checks.map(({ kind, item, count }) => {
      if (!count) throw Error('Invalid doneChecks');
      return { kind, item, count };
    }));
    let tool;
    const open = () => {
      const delivery = createManagedGoalDelivery({
        validateDoneChecks, dataDir, sessionId: 'owner', runtime: { toolPrefix: 'mc', journal: { scope: 'original' } },
        ctx: { sessions: { async flush() {} }, get: () => undefined, logger: () => ({ warn() {} }) },
        tools: [{ name: 'mc_events' }, { name: 'mc_task_agent', inputSchema: { properties: {
          action: { enum: ['start', 'wait', 'status', 'cancel', 'reconcile'] },
          doneChecks: { type: 'array', items: { type: 'object' }, maxItems: 8 },
        } } }],
        client: { async callTool({ name, arguments: args }, _, { signal }) {
          if (args.action === 'wait' || args.after !== undefined) return delay(10_000, undefined, { signal });
          if (name === 'mc_events') return { structuredContent: { data: { run, latestCursor: 0 } } };
          calls.push(args);
          return { structuredContent: { data: { id: args.id, run: args.run } } };
        } },
      });
      delivery.register({ tools: { register(value) { tool = value; } } });
      return delivery;
    };
    const check = { kind: 'inventory_at_least', item: 'oak_log', count: 2 };
    const start = { action: 'start', goal: '收集两块原木', requestKey: 'repeat', doneChecks: [check] };
    const exec = { agent, callId: 'first' };
    let delivery = open();
    try {
      assert.equal(tool.parameters.properties.doneChecks.maxItems, 8);
      await assert.rejects(tool.execute({ ...start, doneChecks: [check, { ...check, count: 0 }] }, exec), /doneChecks/);
      const accepted = await tool.execute(start, exec);
      assert.deepEqual(calls[0].doneChecks, [check]);
      await delivery.close();
      delivery = open();
      await assert.rejects(tool.execute({ ...start, doneChecks: undefined }, exec), /different Minecraft doneChecks/);
      await assert.rejects(tool.execute({ ...start, doneChecks: [{ ...check, count: 3 }] }, exec), /different Minecraft doneChecks/);
      await assert.rejects(tool.execute({ action: 'status', id: accepted.id, doneChecks: [check] }, exec), /fixed/);
      assert.deepEqual(await tool.execute({ ...start, doneChecks: [{ count: 2, item: check.item, kind: check.kind }] }, exec), accepted);
      for (const action of ['status', 'cancel', 'reconcile']) {
        assert.deepEqual(await tool.execute({ action, id: accepted.id }, exec), accepted);
        assert.deepEqual(calls.at(-1), { action, ...accepted });
      }
      assert.deepEqual(calls.map(x => x.action), ['start', 'status', 'status', 'cancel', 'reconcile']);
    } finally {
      await delivery.close();
      await rm(dataDir, { recursive: true, force: true });
    }
  });

test('SDK advice respects owner pause and registered work, with no new game actions', () => {
  const advice = new CoreGoalAdvice(sdk);
  const frame = { goal: { id: 'goal', phase: 'active', activation: 'armed' }, ready: true, nowMs: 0, facts: {},
    execution: { run: 'run', generation: 1, phase: 'started', activeCount: 0, pendingCalls: 0, pendingTactics: 0, detachedCount: 0 } };
  for (let i = 0; i < 3; i++) {
    advice.observe(frame, 'mc_observe', {}, {}, { knownIdle: true, newInformation: false, selectorHash: 'same' });
    advice.sample(frame, { endTurn: true });
  }
  if (sdk.AutonomyRecoveryPolicy) assert.equal(advice.snapshot(frame).recovery.stage, 'inspect');
  frame.nowMs += 90_000;
  advice.sample(frame);
  assert.equal(advice.snapshot(frame).idleCue, 'initial');
  frame.execution.pendingCalls = 1;
  advice.sample(frame);
  if (sdk.ActivityPlanner) assert.equal(advice.snapshot(frame).activity.stage, 'wait');
  assert.equal(advice.snapshot(frame).idleCue, undefined);
  advice.observe(frame, 'mc_body', { op: 'act' }, { execution: { kind: 'task', id: 'body:act',
    evidence: { status: 'unknown', requestId: 'native-id' } } });
  advice.sample(frame, { endTurn: true });
  if (sdk.ActivityPlanner) assert.equal(advice.snapshot(frame).activity.stage, 'reconcile');
  assert.equal(advice.snapshot(frame).originalRequestId, 'native-id');
  advice.observe(frame, 'mc_body', { op: 'result' }, { execution: { kind: 'task', id: 'body:act', terminal: true,
    evidence: { status: 'completed', requestId: 'native-id' } } });
  assert.equal(advice.snapshot(frame).originalRequestId, undefined);
  frame.goal.activation = 'disarmed';
  assert.equal(advice.snapshot(frame), undefined);
});

test('only the matching task terminal resolves an unknown body action across a pause', () => {
  const advice = new CoreGoalAdvice(sdk);
  const frame = { goal: { id: 'A', phase: 'active', activation: 'armed' }, ready: true, facts: {},
    execution: { run: 'run', generation: 7, phase: 'started', activeCount: 0, pendingCalls: 0, pendingTactics: 0, detachedCount: 0 } };
  const receipt = { kind: 'task', id: 'same-id', terminal: false, evidence: { requestId: 'wire-id', status: 'unknown' } };
  const terminal = { ...receipt, terminal: true, evidence: { requestId: 'wire-id', status: 'completed' } };
  advice.observe(frame, 'mc_body', { op: 'act' }, { execution: receipt });
  advice.observe(frame, 'mc_body', { op: 'result' }, { execution: {
    ...receipt, id: 'unrelated', evidence: { requestId: 'other', status: 'unknown' } } });
  frame.goal.activation = 'disarmed';
  assert.equal(advice.snapshot(frame), undefined);
  frame.goal = { ...frame.goal, activation: 'armed', id: 'B' };
  advice.sample(frame, { events: [
    { execution: { ...terminal, kind: 'method' } }, { execution: { ...terminal, kind: 'observation' } },
    { run: 'different', execution: terminal }, { execution: { ...terminal, id: 'other' } },
    { execution: { ...terminal, evidence: { requestId: 'other', status: 'completed' } } },
  ] });
  assert.equal(advice.snapshot(frame).originalRequestId, 'wire-id');
  assert.equal(advice.isPendingBody(receipt), true);
  assert.equal(advice.isPendingBody({ ...receipt, kind: 'method' }), false);
  assert.equal(advice.isPendingBody({ ...receipt, id: 'other' }), false);
  advice.sample(frame, { events: [{ run: 'run', execution: terminal }] });
  assert.equal(advice.snapshot(frame).originalRequestId, undefined);
  advice.observe(frame, 'mc_body', { op: 'act' }, { execution: receipt });
  frame.execution.generation++;
  assert.equal(advice.snapshot(frame).originalRequestId, undefined);
});

test('a lost MCP acknowledgement exposes the host ID without manufacturing a task or retrying', async () => {
  let calls = 0;
  const bridge = new HarnessBridge({ journal: { run: 'session' } }, {
    async callTool() { calls++; throw Error('transport interrupted'); },
  });
  const act = { op: 'act', verb: 'look' };
  await assert.rejects(bridge.call('mc_body', act, {}), /stable DSH call ID/);
  assert.equal(calls, 0);
  const failure = await bridge.call('mc_body', act, { id: 'call-id' });
  assert.equal(failure.isError, true);
  assert.deepEqual(failure.structuredContent.data, { requestId: 'session:call-id', status: 'unknown', retryAllowed: false });
  assert.equal(failure.structuredContent.execution, undefined);
  assert.equal(calls, 1);
});
