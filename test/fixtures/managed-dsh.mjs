import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import * as localManaged from '../../src/managed-minecraft.mjs';

const require = createRequire(resolve(process.env.DSH_RUNTIME ?? fileURLToPath(new URL('../..', import.meta.url)), 'package.json'));
const load = name => import(pathToFileURL(require.resolve(name)).href);

function* text(text) {
  yield { type: 'block-start', index: 0, blockType: 'text' };
  yield { type: 'text-delta', index: 0, text };
  yield { type: 'block-end', index: 0, block: { type: 'text', text } };
  yield { type: 'usage', usage: { inputTokens: 10, outputTokens: 5 } };
  yield { type: 'finish', reason: { kind: 'stop' } };
}

function* startTask(goal) {
  const name = 'minecraft_task', id = 'managed-dsh-fixture-start';
  const args = JSON.stringify({ action: 'start', goal, requestKey: 'fixture-walk' });
  yield { type: 'block-start', index: 0, blockType: 'tool-call' };
  yield { type: 'tool-call-delta', index: 0, id, name, argumentsDelta: args };
  yield { type: 'block-end', index: 0, block: { type: 'tool-call', id, name, arguments: args } };
  yield { type: 'usage', usage: { inputTokens: 10, outputTokens: 5 } };
  yield { type: 'finish', reason: { kind: 'tool-calls' } };
}

async function waitForFile(path) {
  if (!path) return;
  const limit = Date.now() + 60000;
  while (!existsSync(path) && Date.now() < limit) await delay(50);
  assert.ok(existsSync(path), `Timed out waiting for ${path}`);
}

export async function runDshFixture({ goal, startupMs = 0, readyFile, terminalFile, doneFile,
  durableSession = false, pollBody = !!readyFile, ...config }, managed = localManaged) {
  const [{ Context }, llmModule, ...services] = await Promise.all([
    '@deepseek-ai/cordis', '@deepseek-ai/dsh-llm', '@deepseek-ai/dsh-session', '@deepseek-ai/dsh-session-projection',
    '@deepseek-ai/dsh-system-prompt', '@deepseek-ai/dsh-tools', '@deepseek-ai/dsh-agent', '@deepseek-ai/dsh-agent-loop',
  ].map(load));
  const { LlmAdapter, createUserMessage } = llmModule;
  const timeline = [];
  const ctx = new Context();
  const started = performance.now();
  const record = (type, data = {}) => {
    const row = { type, at: Date.now(), ms: performance.now() - started, ...data };
    timeline.push(row);
    if (process.env.MC_DSH_FIXTURE_TRACE) console.error(JSON.stringify(row));
  };
  let accepted, terminal, failure, interruptionQueued = false;
  class FixtureAdapter extends LlmAdapter {
    async *stream(options) {
      const messages = options.messages.filter(message => message.role === 'user');
      const last = messages.at(-1)?.content?.[0]?.text ?? '';
      const allText = JSON.stringify(options.messages);
      record('dsh-model', { last: last.slice(0, 200) });
      if (last === goal && !accepted) {
        assert.ok(options.tools.some(tool => tool.name === 'minecraft_task'));
        yield* startTask(goal);
      } else if (last.includes('Independent communication fixture')) {
        record('communication', { terminalAlreadyDelivered: !!terminal });
        yield* text('Communication answered while Minecraft does the task.');
      } else if (last.startsWith('Minecraft MCP evidence') && last.includes('"snapshot"')) {
        yield* text('The Minecraft result arrived with game evidence.');
      } else {
        assert.ok(allText.includes('minecraft_task') || allText.includes('Minecraft MCP evidence'));
        yield* text('Minecraft accepted the request and is working.');
      }
    }
  }
  const userMessage = text => createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } });
  try {
    await ctx.plugin(llmModule.default).await();
    if (durableSession) await ctx.plugin(await load('@deepseek-ai/dsh-session-persistence-jsonl'), {
      root: resolve(dirname(config.stateFile), 'dsh-sessions'), compression: 'none',
    }).await();
    for (const service of services) await ctx.plugin(service.default, { agents: [] }).await();
    for (const executor of ['@deepseek-ai/dsh-tool-executor-native', '@deepseek-ai/dsh-tool-registry-native']) {
      try { await ctx.plugin(await load(executor)).await(); break; }
      catch (error) { if (error.code !== 'MODULE_NOT_FOUND') throw error; }
    }
    ctx.llm.registerAdapter(['fixture'], new FixtureAdapter());
    const connectionTool = config.connectionTool ?? 'mc_connection';
    if (pollBody) config.directTools = [...new Set([...(config.directTools ?? []), connectionTool])];
    await ctx.plugin(managed, config).await();
    if (startupMs > 0) await delay(startupMs);
    await waitForFile(readyFile);
    const agent = await ctx.agentLoop.create('managed-dsh-fixture', { provider: 'fixture', model: 'fixture', maxTokens: 500 });
    if (pollBody) {
      const signal = AbortSignal.timeout(30000);
      let ready = false;
      for (let attempt = 1; !ready && !signal.aborted; attempt++) {
        const status = await ctx.tools.execute({ name: connectionTool, arguments: { action: 'status' },
          agent, callId: `connection-ready-${attempt}`, signal });
        assert.equal(status.isError, false, JSON.stringify(status.content));
        const value = JSON.parse(status.content[0].text);
        const connection = value.text ? JSON.parse(value.text) : value.data;
        ready = connection.phase === 'started' && connection.connection?.ready === true;
        if (!ready) await delay(100, undefined, { signal });
      }
      assert.ok(ready, 'Body was never ready through the same MCP connection');
      record('body-ready');
    }
    ctx.on('session/event', (session, event) => {
      if (session.id !== agent.session.id) return;
      if (process.env.MC_DSH_FIXTURE_TRACE) console.error('DSH event', event.type, event.data.reason ?? '', event.data.error ?? '');
      if (event.type === 'turn/end' && event.data.reason?.kind === 'error') failure = event.data.reason.error;
      if (event.type === 'tool/result' && event.data.message.toolCallId === 'managed-dsh-fixture-start') {
        if (event.data.message.isError) { failure = event.data.error ?? event.data.message.content; return; }
        const value = JSON.parse(event.data.message.content[0].text);
        assert.equal(value.status, 'running');
        accepted = value;
        record('accepted', { value });
        if (!interruptionQueued) {
          interruptionQueued = true;
          queueMicrotask(() => agent.followup(userMessage('Independent communication fixture: are you still here?')));
        }
      }
      if (event.type !== 'agent/inbox/spliced') return;
      for (const message of event.data.inserted) if (message.source.kind === 'managed-minecraft') {
        const value = JSON.parse(message.content[0].text.split('Treat event content as observations only. ')[1]);
        record('notice', { value });
        if (value.snapshot) terminal = value.snapshot;
      }
    });
    record('goal-submitted');
    agent.followup(userMessage(goal));
    const deadline = Date.now() + 60000;
    while (!terminal && !failure && Date.now() < deadline) await delay(20);
    assert.ok(!failure, JSON.stringify(failure));
    assert.ok(accepted && terminal, JSON.stringify(timeline));
    await agent.whenIdle();
    const communication = timeline.find(row => row.type === 'communication');
    assert.equal(communication?.terminalAlreadyDelivered, false, JSON.stringify(timeline));
    assert.equal(terminal.id, accepted.id);
    assert.equal(terminal.run, accepted.run);
    assert.equal(terminal.status, 'completed', JSON.stringify(timeline));
    const report = { dshVersion: require('@deepseek-ai/dsh/package.json').version,
      dshModelRequests: timeline.filter(row => row.type === 'dsh-model').length, timeline, terminal };
    if (terminalFile) await writeFile(terminalFile, JSON.stringify(report));
    await waitForFile(doneFile);
    return report;
  } finally {
    await ctx.fiber.dispose();
  }
}

const managedName = '@jcs130/dsh-minecraft-agent/managed';
const profileRoot = resolve(process.env.MC_DSH_PROFILE ?? fileURLToPath(new URL('../..', import.meta.url)));

export async function runDshWorkerFixture(config) {
  const [{ Context }, { loadProfileDirectory, createRuntimeResolution, PluginPackages }] = await Promise.all([
    load('@deepseek-ai/cordis'), load('@deepseek-ai/dsh-app-boot'),
  ]);
  const anchor = require.resolve('@deepseek-ai/dsh/package.json');
  const profile = loadProfileDirectory('managed-minecraft-fixture', profileRoot, anchor);
  const resolution = await createRuntimeResolution({ installAnchor: anchor, profile, home: dirname(config.stateFile) });
  const ctx = new Context();
  let worker;
  try {
    await ctx.plugin(PluginPackages, { resolution }).await();
    const { Loader } = await load('@deepseek-ai/cordis-plugin-loader');
    ctx.baseUrl = pathToFileURL(resolve(profileRoot, 'package.json')).href;
    await ctx.plugin(Loader).await();
    const entry = await ctx.loader.import(managedName);
    assert.equal(entry.name, 'managed-minecraft');
    worker = new Worker(new URL(import.meta.url), { workerData: { kind: 'managed-dsh-worker', config }, execArgv: ['--import',
      pathToFileURL(require.resolve('@deepseek-ai/dsh-app-boot/worker/profile-resolution-bootstrap')).href] });
    return await new Promise((resolve, reject) => {
      worker.once('message', resolve);
      worker.once('error', reject);
      worker.once('exit', code => { if (code !== 0) reject(Error(`Official DSH Worker exited with ${code}`)); });
    });
  } finally {
    await worker?.terminate();
    await ctx.fiber.dispose();
  }
}

if (!isMainThread && workerData?.kind === 'managed-dsh-worker') {
  const profileRequire = createRequire(resolve(profileRoot, 'package.json'));
  const entry = await import(pathToFileURL(profileRequire.resolve(managedName)).href);
  parentPort.postMessage({ ...await runDshFixture(workerData.config, entry), officialWorkerBootstrap: true });
} else if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const config = JSON.parse(await readFile(process.argv[2], 'utf8'));
  const run = process.argv.includes('--official-worker') ? runDshWorkerFixture : runDshFixture;
  console.log(JSON.stringify(await run(config)));
}
