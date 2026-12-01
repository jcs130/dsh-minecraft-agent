import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { ManagedMinecraftClient } from '../src/managed-minecraft.mjs';
import { runDshFixture, runDshWorkerFixture } from './fixtures/managed-dsh.mjs';

const goal = '去附近那棵树旁，到了告诉我';
const config = dir => ({ goal, binding: 'fixture-local', connectBody: true,
  stateFile: join(dir, 'tasks.json'), directTools: ['mc_do'],
  transport: { command: process.execPath, args: [fileURLToPath(new URL('./fixtures/managed-mcp.mjs', import.meta.url))] } });

test('DSH keeps its native loop available while the MCP body works and delivers completion evidence', { timeout: 15000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-managed-minecraft-'));
  try {
    const report = await runDshFixture({ ...config(dir), durableSession: true, pollBody: true });
    const notices = report.timeline.filter(item => item.type === 'notice').map(item => item.value);
    const events = notices.flatMap(item => item.events ?? []);
    assert.deepEqual(events.map(event => event.type), ['minecraft.task_agent.accepted', 'minecraft.chat', 'minecraft.task_agent.progress']);
    assert.equal(new Set(events.map(event => event.id)).size, events.length);
    assert.deepEqual(notices.at(-1).snapshot.result.evidence.position, { x: 7, y: 65, z: 2 });
    assert.equal(notices.at(-1).event.type, 'minecraft.task_agent.terminal');
    assert.equal(report.dshModelRequests, 4);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('official DSH profile loader and Worker load the packaged managed entry', { timeout: 20000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-managed-worker-'));
  try {
    const report = await runDshWorkerFixture(config(dir));
    assert.equal(report.officialWorkerBootstrap, true);
    assert.equal(report.terminal.status, 'completed');
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('lost submission response resumes the same task and event cursor without replaying the write', { timeout: 5000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-managed-replay-'));
  const firstWait = Promise.withResolvers(), replayed = Promise.withResolvers(), delivered = Promise.withResolvers();
  const calls = [], messages = [];
  let stored, first = true;
  const agent = { session: { id: 'original', seq: 0 }, inject: message => messages.push(message),
    followup: message => { messages.push(message); delivered.resolve(); } };
  const emit = (id, run, cursor) => ({ id, run, cursor, type: 'minecraft.chat', ts: '2026-12-01T07:00:00.000Z',
    source: { kind: 'test' } });
  const open = () => new ManagedMinecraftClient({ binding: 'old-server', path: join(dir, 'tasks.json'),
    flush: async () => {}, log: { warn(...args) { assert.fail(args.join(' ')); } }, taskTool: 'task', eventsTool: 'events', retryBodyReadiness: true,
    client: { close: async () => {}, callTool: async ({ name, arguments: args }, _, { signal }) => {
      calls.push({ name, ...args });
      let data;
      if (name === 'events') {
        if (!args.run) data = { run: 'old-run', latestCursor: 5 };
        else if (first) return delay(20000, undefined, { signal });
        else if (args.run === 'old-run') data = { run: 'old-run', nextCursor: 6,
          events: [emit('same-native-event', 'old-run', 6)], resume: { run: 'new-run', after: 0 } };
        else if (args.after === 0) {
          data = { run: 'new-run', nextCursor: 1, events: [emit('same-native-event', 'new-run', 1)] };
          replayed.resolve();
        } else {
          if (args.waitMs > 0) await delay(20000, undefined, { signal });
          data = { run: 'new-run', nextCursor: args.after, events: [] };
        }
      } else if (args.action === 'start') {
        stored = { run: args.run, id: args.id, status: 'running', result: null };
        throw Error('transport disconnected after start');
      } else if (args.action === 'status') data = stored;
      else if (args.action === 'wait') {
        if (first) { firstWait.resolve(); return delay(20000, undefined, { signal }); }
        await replayed.promise;
        data = { ...stored, status: 'interrupted', result: { status: 'interrupted', summary: 'Original run unavailable' } };
      }
      return { structuredContent: { data } };
    } },
  });
  const exec = { agent, callId: 'call', signal: new AbortController().signal };
  const start = { action: 'start', goal, requestKey: 'resume-fixture' };
  const before = open();
  let after;
  try {
    await assert.rejects(before.execute(start, exec), /transport disconnected/);
    await firstWait.promise;
    await before.close();
    first = false;
    after = open();
    await assert.rejects(after.execute({ action: 'cancel', id: stored.id }, { ...exec, agent: { session: { id: 'another' } } }), /not registered/);
    assert.deepEqual(await after.execute(start, { ...exec, callId: 'another attempt' }), stored);
    await delivered.promise;
    assert.equal(calls.filter(call => call.action === 'start').length, 1);
    assert.ok(calls.some(call => call.name === 'events' && call.run === 'old-run' && call.after === 5));
    assert.ok(calls.some(call => call.name === 'events' && call.run === 'new-run' && call.after === 0));
    assert.equal(messages.filter(message => message.content[0].text.includes('same-native-event')).length, 1);
    assert.match(messages.at(-1).content[0].text, /interrupted/);
  } finally {
    await before.close();
    await after?.close();
    await rm(dir, { recursive: true, force: true });
  }
});
