/**
 * Run with node test/fixtures/body-world-evidence.mjs [--strict].
 * Synthetic bodies and planner, installed public SDK, real DSH delivery and in-memory MCP.
 * Baseline prints the same verdicts as strict mode. Only strict mode fails on a rejected verdict.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as sdk from 'agent-mc-world/client';
import { createMinecraftMcpServer } from 'agent-mc-world/mcp';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { configuredBody } from '../../src/harness-composition.mjs';
import { createManagedGoalDelivery, createManagedGoalOptions, managedVerification } from '../../src/harness-managed-goals.mjs';

const require = createRequire(import.meta.url);
const coreVersion = require('agent-mc-world/package.json').version;
const strict = process.argv.includes('--strict');
const kinds = ['mineflayer', 'numen', 'maid'];
const matrix = ['none', 'key', 'no-dimension', 'other-dimension', 'missing-position', 'stale'];
const transitions = ['same', 'changed-world', 'changed-dimension', 'missing-key', 'added-key',
  'changed-generation', 'changed-server', 'changed-body', 'constant-null', 'snapshot-only', 'both-dimension'];
const reach = { kind: 'reach_position', at: [1, 65, 0], radius: 1 };
const inventory = { kind: 'inventory_at_least', item: 'oak_log', count: 2 };
const checks = {
  reach: [reach], far: [{ ...reach, at: [200, 65, 0] }], inventory: [inventory], both: [reach, inventory],
  blueprint: [{ kind: 'blueprint_complete', key: 'fixture' }],
  cursor: [{ kind: 'blueprint_progress', key: 'fixture', minCursor: 1 }], bare: undefined,
};

function fixture(kind, scenario) {
  const transition = transitions.includes(scenario);
  const hasKey = scenario === 'key' || (transition && !['constant-null', 'snapshot-only', 'both-dimension', 'added-key'].includes(scenario));
  const identity = { kind, bodyId: kind + '-1', ownerId: 'owner', generation: 'gen-1',
    world: { serverId: 'fixture', worldKey: hasKey ? 'world-A' : null, dimension: scenario === 'no-dimension' ? null : 'overworld' },
    scope: { realm: 'fixture', account: 'owner', agent: kind } };
  let moved = false, latest = null;
  const snapshotDimension = () => scenario === 'other-dimension' || (moved && scenario === 'snapshot-only')
    ? 'the_nether' : identity.world.dimension;
  const position = () => scenario === 'missing-position' ? null : { x: transition && !moved ? 200 : 1, y: 65, z: 0 };
  const adapter = {
    kind, identity: () => structuredClone(identity), lifecycle: () => 'ready',
    capabilities: () => ({ kind, protocol: sdk.BODY_PROTOCOL, actions: {}, nativeActions: [] }),
    async spawn() {}, async destroy() {}, subscribe: () => () => {},
    async snapshot() {
      latest = { sampledAt: new Date(Date.now() - (scenario === 'stale' ? 10_000 : 0)).toISOString(),
        position: position(), inventory: { oak_log: 2 }, health: 20, food: 20, dimension: snapshotDimension(), lifeState: 'alive' };
      return structuredClone(latest);
    },
  };
  return {
    adapter,
    // Capture exactly the identity the adapter advertises. A dimension is never a substitute for a missing world key.
    state: () => ({ ...adapter.identity(), position: position(), snapshotDimension: snapshotDimension(), lastSample: latest }),
    decide() {
      if (!transition || moved) return;
      moved = true;
      if (scenario === 'changed-world' || scenario === 'changed-dimension') identity.world.worldKey = 'world-B';
      if (scenario === 'changed-dimension' || scenario === 'both-dimension') identity.world.dimension = 'the_nether';
      if (scenario === 'missing-key') identity.world.worldKey = null;
      if (scenario === 'added-key') identity.world.worldKey = 'world-A';
      if (scenario === 'changed-generation') identity.generation = 'gen-2';
      if (scenario === 'changed-server') identity.world.serverId = 'foreign';
      if (scenario === 'changed-body') identity.bodyId = 'foreign';
    },
  };
}

function receipt(snapshot) {
  const result = snapshot?.result;
  const evidence = result?.evidence ?? null;
  const verified = snapshot?.verified === true || result?.verified === true || result?.goalCompleted === true
    || evidence?.verified === true || Boolean(evidence?.observations?.verifiedBy);
  return { id: snapshot?.id, run: snapshot?.run, status: snapshot?.status, resultStatus: result?.status, verified, evidence };
}

function judge(row) {
  const { scenario, check, before, after, start, notice, status, reconcile } = row;
  const realWorld = typeof before.world.worldKey === 'string' && !!before.world.worldKey.trim()
    && before.world.worldKey === after.world.worldKey && before.world.serverId === after.world.serverId
    && before.generation === after.generation && before.bodyId === after.bodyId;
  const spatial = check !== 'inventory' && check !== 'bare';
  const expected = scenario === 'stale' ? 'unverified' : check === 'bare' ? 'reported'
    : check === 'inventory' || (['reach', 'both'].includes(check) && ['key', 'same'].includes(scenario)) ? 'completed' : 'unverified';
  const violations = [];
  const finals = [notice, status, reconcile];
  const success = r => r.verified || [r.status, r.resultStatus].some(s => s === 'completed' || s === 'verified');
  if (!start.id || !start.run || finals.some(r => !r.error && (r.id !== start.id || r.run !== start.run)))
    violations.push('receipt_identity_mismatch');
  const unconfirmed = notice.status === 'unconfirmed' && status.error && reconcile.error;
  if (!unconfirmed && finals.some(r => r.error || !r.status || r.status !== notice.status))
    violations.push('inconsistent_receipts');
  if (spatial && !realWorld && [start, ...finals].some(success)) violations.push('spatial_success_without_world_identity');
  if (expected === 'unverified' && [start, ...finals].some(success)) violations.push('unproven_success');
  if (expected === 'reported' && finals.some(r => r.status !== 'reported' || success(r))) violations.push('unchecked_finish');
  if (expected === 'completed' && finals.some(r => r.status !== 'completed' || r.evidence?.observations?.verifiedBy !== 'done_checks'))
    violations.push('missing_positive_evidence');
  return { expected, realWorld, compliant: !violations.length, violations };
}

async function exercise(tool, state, scenario, check) {
  const before = state();
  const pending = Promise.withResolvers();
  const agent = { session: { id: 'owner', seq: 0 }, inject() {}, followup: pending.resolve };
  const exec = { agent, callId: scenario + '-' + check };
  const doneChecks = checks[check];
  const start = receipt(await tool.execute({ action: 'start', goal: 'Check the requested result in the original world',
    ...(doneChecks ? { doneChecks } : {}) }, exec));
  const timeout = setTimeout(() => pending.reject(Error('No DSH terminal notice')), 10_000);
  let message;
  try { message = await pending.promise; } finally { clearTimeout(timeout); }
  const text = message.content[0].text;
  const delivery = JSON.parse(text.slice(text.indexOf('{')));
  const notice = delivery.snapshot ? receipt(delivery.snapshot)
    : { id: delivery.taskId, run: delivery.bodyRun, status: delivery.state, reason: delivery.reason };
  const query = async action => {
    try { return receipt(await tool.execute({ action, id: start.id }, exec)); }
    catch (error) { return { error: error.message }; }
  };
  const status = await query('status'), reconcile = await query('reconcile');
  const row = { kind: before.kind, scenario, check, doneChecks: doneChecks ?? [], before, after: state(), start, notice, status, reconcile };
  return { ...row, verdict: judge(row) };
}

async function run(kind, scenario, rows) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-world-evidence-'));
  const { adapter, state, decide } = fixture(kind, scenario);
  const { bodyId, world: { serverId } } = adapter.identity();
  const body = configuredBody({ dataDir: root }, { adapter, bodyId, serverId });
  const runtime = body.create(sdk, { dataDir: join(body.dataDir, 'body'), log: sdk.nullLogger(),
    cfg: { ...structuredClone(sdk.MINECRAFT_CLIENT_DEFAULTS), enabled: true, host: 'fixture.invalid', username: 'AdapterQA' } });
  const verification = managedVerification(sdk, runtime);
  const taskAgent = createManagedGoalOptions({ ...verification, sessionId: 'owner', route: { model: 'fixture' },
    tools: ['mc_body'], llm: { async *stream({ messages }) {
      const input = JSON.parse(messages[0].content[0].text);
      decide();
      yield { type: 'text-delta', text: JSON.stringify({ type: input.verificationFailed ? 'blocked' : 'finish', summary: 'model report' }) };
      yield { type: 'finish', reason: { kind: 'stop' } };
    } } });
  const server = createMinecraftMcpServer(runtime, coreVersion, { turnOwnership: 'host', taskAgent, catalog: 'compact' });
  const client = new Client({ name: 'dsh-world-evidence', version: require('../../package.json').version });
  const [left, right] = InMemoryTransport.createLinkedPair();
  let delivery, tool;
  try {
    await server.connect(left);
    await client.connect(right);
    const { tools } = await client.listTools();
    delivery = createManagedGoalDelivery({ ...verification, runtime, tools, dataDir: body.dataDir, sessionId: 'owner', client,
      ctx: { get: () => undefined, sessions: { async flush() {} }, logger: () => ({ warn() {} }) } });
    delivery.register({ tools: { register(value) { tool = value; } } });
    if (!tool?.parameters?.properties?.doneChecks) throw Error('The installed consumer does not expose doneChecks');
    await runtime.connect();
    for (const check of matrix.includes(scenario) ? Object.keys(checks) : ['reach'])
      rows.push(await exercise(tool, state, scenario, check));
  } finally {
    try {
      await delivery?.close();
      await client.close();
      await server.close();
      await runtime.disconnect();
    } finally { await rm(root, { recursive: true, force: true, maxRetries: 5 }); }
  }
}

const rows = [];
for (const kind of kinds) for (const scenario of [...matrix, ...transitions]) await run(kind, scenario, rows);
const failures = rows.filter(r => !r.verdict.compliant);
const matrixCount = rows.filter(r => matrix.includes(r.scenario)).length;
console.log(JSON.stringify({ coreVersion, dshVersion: require('../../package.json').version, node: process.version,
  mode: strict ? 'strict' : 'baseline', simulation: true,
  summary: { total: rows.length, matrix: matrixCount, transitions: rows.length - matrixCount,
    compliant: rows.length - failures.length, failed: failures.length }, rows }));
if (strict && failures.length) process.exitCode = 1;
