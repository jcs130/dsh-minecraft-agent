import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const [pluginPath, hostPath, serverJar, evidencePath] = process.argv.slice(2);
assert.ok(pluginPath && hostPath && serverJar && evidencePath,
  'Usage: managed-quick-setup-java.mjs <installed plugin> <official DSH install> <Java 1.21.1 jar> <new evidence directory>');
assert.equal(process.env.MC_TASK_FIXTURE_ACCEPT_EULA, '1', 'Set this fixture flag after accepting the Minecraft server EULA');
const jar = resolve(serverJar);
assert.equal(createHash('sha1').update(await readFile(jar)).digest('hex'), '59353fb40c36d304f2035d51e7d6e6baa98dc05c');
const directory = resolve(evidencePath);
await mkdir(directory);
const host = createRequire(resolve(hostPath, 'package.json'));
const pluginPathResolved = resolve(pluginPath);
const plugin = createRequire(resolve(pluginPathResolved, 'package.json'));
const load = (name, resolver = host) => import(pathToFileURL(resolver.resolve(name)).href);
const player = 'WizardFixture';
const goal = '走到附近那棵橡树旁，到了告诉我。';
const interruption = '现在能收到我的消息吗？';
const timeline = [];
const receipt = { host: host('@deepseek-ai/dsh/package.json').version, plugin: plugin('./package.json').version, goal, timeline };
const record = (event, fields = {}) => timeline.push({ event, at: Date.now(), ...fields });

async function until(check, label, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await delay(80);
  }
  throw Error(`Timed out: ${label}`);
}

async function startRealm() {
  const root = join(directory, 'realm');
  await mkdir(root);
  const socket = createServer();
  socket.listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const { port } = socket.address();
  await new Promise(done => socket.close(done));
  await writeFile(join(root, 'eula.txt'), 'eula=true\n');
  await writeFile(join(root, 'server.properties'), [
    'server-ip=127.0.0.1', `server-port=${port}`, 'online-mode=false', 'enforce-secure-profile=false',
    'level-type=minecraft:flat', 'level-seed=1', 'spawn-protection=0', 'view-distance=3', 'simulation-distance=3',
    'difficulty=peaceful', 'gamemode=survival', 'max-players=2',
  ].join('\n'));
  const proc = spawn(process.env.MC_TASK_FIXTURE_JAVA ?? 'java', ['-Xms256M', '-Xmx768M', '-XX:ActiveProcessorCount=4', '-jar', jar, 'nogui'],
    { cwd: root, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  const exit = Promise.race([once(proc, 'exit'), once(proc, 'error')]).catch(() => {});
  let output = '';
  proc.stdin.on('error', () => {});
  for (const stream of [proc.stdout, proc.stderr]) stream.on('data', chunk => { output += chunk.toString('utf8'); });
  const commands = async (...lines) => {
    const from = output.length;
    proc.stdin.write([...lines, 'time query gametime'].join('\n') + '\n');
    return until(() => /The time is \d+/u.test(output.slice(from)) && output.slice(from), 'Java console response', 5000);
  };
  const close = async () => {
    if (proc.exitCode === null && !proc.killed) {
      proc.stdin.write('stop\n');
      if (!await Promise.race([exit.then(() => true), delay(12_000, false, { ref: false })])) proc.kill();
    }
    await writeFile(join(root, 'server.log'), output);
  };
  try {
    await until(() => output.includes('Done ('), 'Java ready', 90_000);
    await commands('gamerule doMobSpawning false', 'gamerule spawnChunkRadius 0', 'forceload add -16 -16 31 15');
    await commands('fill -8 63 -8 25 63 8 minecraft:stone', 'fill 15 64 0 15 67 0 minecraft:oak_log',
      'fill 14 68 -1 16 68 1 minecraft:oak_leaves[persistent=true]', 'gamerule spawnRadius 0', 'setworldspawn 0 64 0');
  } catch (error) { await close(); throw error; }
  return { port, commands, close, log: () => output, async position() {
    const reply = await commands(`execute if block 15 65 0 minecraft:oak_log run data get entity ${player} Pos`);
    return reply.match(/entity data: \[([^\]]+)\]/u)?.[1].split(',').map(axis => Number(axis.trim().replace(/d$/u, ''))) ?? null;
  } };
}

function* message(text) {
  yield { type: 'block-start', index: 0, blockType: 'text' };
  yield { type: 'text-delta', index: 0, text };
  yield { type: 'block-end', index: 0, block: { type: 'text', text } };
  yield { type: 'usage', usage: { inputTokens: 20, outputTokens: 8 } };
  yield { type: 'finish', reason: { kind: 'stop' } };
}

function* taskCall() {
  const name = 'minecraft_task', id = 'wizard-managed-start';
  const args = JSON.stringify({ action: 'start', goal, requestKey: 'oak-walk-wizard' });
  yield { type: 'block-start', index: 0, blockType: 'tool-call' };
  yield { type: 'tool-call-delta', index: 0, id, name, argumentsDelta: args };
  yield { type: 'block-end', index: 0, block: { type: 'tool-call', id, name, arguments: args } };
  yield { type: 'usage', usage: { inputTokens: 20, outputTokens: 8 } };
  yield { type: 'finish', reason: { kind: 'tool-calls' } };
}

function taskDecision(input) {
  assert.equal(input.goal, goal);
  if (!input.recent.length) return { type: 'call', tool: 'mc_observe', args: { mode: 'voxels', format: 'visible',
    bounds: [9, 1, 0, 16, 1, 0] } };
  if (input.recent.length === 1) {
    const measured = JSON.parse(input.recent[0].text);
    const log = measured.blocks?.find(([, , , id]) => measured.palette[id]?.name === 'oak_log');
    assert.ok(log, 'Planner must observe the oak log');
    return { type: 'call', tool: 'mc_do', args: { steps: [{ skill: 'goto', at: [log[0]-1, log[1]-1, log[2]], exact: true, walkOnly: true }] } };
  }
  const terminal = input.recent.at(-1)?.execution;
  assert.equal(terminal?.phase, 'completed');
  return { type: 'finish', summary: '已移动到橡树旁，导航回执显示完成。' };
}

async function main(realm) {
  const [{ Context }, llm, persistence, authModule, ...serviceModules] = await Promise.all([
    '@deepseek-ai/cordis', '@deepseek-ai/dsh-llm', '@deepseek-ai/dsh-session-persistence-jsonl', '@deepseek-ai/dsh-client-connection',
    '@deepseek-ai/dsh-session', '@deepseek-ai/dsh-session-projection', '@deepseek-ai/dsh-system-prompt',
    '@deepseek-ai/dsh-tools', '@deepseek-ai/dsh-agent', '@deepseek-ai/dsh-agent-loop', '@deepseek-ai/dsh-token-meter',
    '@deepseek-ai/dsh-session-query', '@deepseek-ai/dsh-goal',
  ].map(name => load(name)));
  const ctx = new Context();
  let accepted, terminal, failure, frontSubmitted = false;
  const profileHome = join(directory, 'active-profile');
  const options = { provider: 'fixture', model: 'fixture' };
  class Fixture extends llm.LlmAdapter {
    async resolveModel(provider, id) { return { provider, id, name: id, context: { contextWindow: 131072 }, inputModalities: ['text'] }; }
    async *stream(request) {
      const users = (request.messages ?? []).filter(msg => msg.role === 'user').flatMap(msg => msg.content)
        .filter(block => block.type === 'text').map(block => block.text);
      const input = users.map(text => {
        try { return JSON.parse(text); } catch { return null; }
      }).filter(value => value?.goal === goal && Array.isArray(value?.recent)).at(-1);
      if (input && !request.tools?.some(tool => tool.name === 'minecraft_task')) {
        const decision = taskDecision(input);
        record('planner', { decision });
        yield* message(JSON.stringify(decision));
      } else if (!frontSubmitted && users.includes(goal)) {
        assert.ok(request.tools?.some(tool => tool.name === 'minecraft_task'), 'Quick setup should install the hosted tool');
        assert.ok(request.tools?.some(tool => tool.name === 'mc_do'), 'Existing direct actions must remain available');
        frontSubmitted = true;
        record('front-delegate');
        yield* taskCall();
      } else if (!timeline.some(row => row.event === 'front-other-message') && users.includes(interruption)) {
        record('front-other-message', { terminalSeen: !!terminal });
        yield* message('可以，我正在接收消息。');
      } else yield* message(terminal ? '收到了任务的游戏回执。' : '任务已受理。');
    }
  }
  const makeUser = text => llm.createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } });
  try {
    const installed = resolve(pluginPathResolved, '../../..');
    let entry;
    if (existsSync(join(installed, 'pnpm-workspace.yaml'))) {
      const { createRuntimeResolution, loadProfileDirectory, PluginPackages } = await load('@deepseek-ai/dsh-app-boot');
      const anchor = host.resolve('@deepseek-ai/dsh/package.json');
      const profile = loadProfileDirectory('web', installed, anchor);
      await ctx.plugin(PluginPackages, { resolution: await createRuntimeResolution({ installAnchor: anchor, profile, home: profileHome }) }).await();
      const { Loader } = await load('@deepseek-ai/cordis-plugin-loader');
      ctx.baseUrl = pathToFileURL(join(installed, 'package.json')).href;
      await ctx.plugin(Loader).await();
      entry = await ctx.get('loader').import('@jcs130/dsh-minecraft-agent');
    } else {
      entry = await import(pathToFileURL(join(pluginPathResolved, 'lib/plugins/mc-harness.mjs')).href);
    }
    await ctx.plugin(llm.default).await();
    await ctx.plugin(persistence, { root: join(directory, 'dsh-sessions'), compression: 'none' }).await();
    for (const [index, service] of serviceModules.entries()) {
      await ctx.plugin(service.default, index === 5 ? { agents: [] } : {}).await();
    }
    for (const name of ['@deepseek-ai/dsh-tool-executor-native', '@deepseek-ai/dsh-tool-registry-native']) {
      try {
        await ctx.plugin(await load(name)).await();
        break;
      } catch (error) { if (error.code !== 'MODULE_NOT_FOUND') throw error; }
    }
    ctx.llm.registerAdapter(['fixture'], new Fixture());
    await ctx.plugin({ name: 'wizard-acceptance-home', apply(root) {
      root.provide('profileContext', { dir: profileHome });
      root.provide('agentDefaultModel', { currentSelection: () => options });
      root.provide('webServer', { port: 18039 });
    } }).await();
    const { ConnectionAuthentication, HostConnectionService } = authModule;
    if (ConnectionAuthentication) await ctx.plugin({ name: 'fixture-owner-auth', apply(root) { new ConnectionAuthentication(root); } }).await();
    await ctx.plugin({ name: 'fixture-owner-connection', inject: ConnectionAuthentication ? ['connection.authentication'] : [],
      apply(root) { new HostConnectionService(root, [], { isAuthenticated: () => true }); } }).await();
    await ctx.plugin(entry, { quickSetup: true }).await();
    const handler = ctx.get('connection').createSharedFetchHandler('/api');
    const setup = async (action, config) => {
      const request = new Request('http://localhost/api/mc-harness/setup', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ type: 'client-request', rpcId: 'wizard-test', method: 'mc-harness/setup', payload: { action, config } }),
      });
      const response = await handler.fetch(request, { principal: { kind: 'owner' } });
      const result = (await response.json()).result;
      assert.equal(result.ok, true, JSON.stringify(result));
      return result.value;
    };
    const form = { address: `127.0.0.1:${realm.port}`, username: player, version: '1.21.1', auth: 'offline',
      managedGoals: true, viewerEnabled: false, listenPublicChat: false };
    await setup('save', form);
    const quickFile = join(profileHome, 'minecraft-agent', 'quick-setup.json');
    const saved = JSON.parse(await readFile(quickFile, 'utf8'));
    assert.equal(saved.config.managedGoals, true);
    assert.equal(saved.config.enabled, false);
    assert.ok(!realm.log().includes(`${player} joined the game`));
    record('wizard-saved', { modelConfiguredByPlugin: false, bodyJson: false });
    await setup('configure', form);
    await until(async () => {
      const current = await setup('state');
      if (current.phase === 'failed') throw Error(`Wizard startup failed: ${current.error}`);
      return realm.log().includes(`${player} joined the game`);
    }, 'wizard body joined', 240_000);
    await realm.commands(`tp ${player} 0.5 64 0.5 -90 0`);
    const profileData = saved.config.dataDir;
    await until(() => existsSync(join(profileData, 'session-id.txt')), 'DSH session ready', 20_000);
    const sessionId = (await readFile(join(profileData, 'session-id.txt'), 'utf8')).trim();
    const agent = ctx.agents.get(sessionId);
    assert.equal(agent?.session?.id, sessionId);
    await until(async () => (await setup('state')).phase === 'enabled', 'wizard enabled');
    ctx.on('session/event', (session, event) => {
      if (session.id !== sessionId) return;
      if (event.type === 'turn/end' && event.data.reason?.kind === 'error') failure = event.data.reason;
      if (event.type === 'tool/result' && event.data.message.toolCallId === 'wizard-managed-start') {
        const text = event.data.message.content[0].text;
        try { accepted = JSON.parse(text); } catch { failure = { toolResult: text }; return; }
        record('task-accepted', { id: accepted.id, status: accepted.status });
        queueMicrotask(() => agent.followup(makeUser(interruption)));
      }
      if (event.type === 'agent/inbox/spliced') for (const message of event.data.inserted) {
        const text = message.content?.[0]?.text;
        if (message.source.kind !== 'managed-minecraft' || !text?.includes('Treat event content as observations only. ')) continue;
        const notice = JSON.parse(text.split('Treat event content as observations only. ')[1]);
        if (notice.snapshot) {
          terminal = notice.snapshot;
          record('terminal-notified', { id: terminal.id, status: terminal.status });
        }
      }
    });
    record('goal-submitted', { sessionId });
    agent.followup(makeUser(goal));
    await until(() => terminal || failure, 'native DSH received terminal', 45_000);
    assert.ok(!failure, JSON.stringify(failure));
    assert.equal(accepted?.status, 'running');
    assert.equal(terminal.id, accepted.id);
    assert.equal(terminal.status, 'reported', 'Ordinary model claims must remain distinct from verified completion');
    const navigation = terminal.result.steps.find(step => step.tool === 'mc_do');
    assert.equal(navigation.execution.phase, 'completed');
    const position = await realm.position();
    assert.ok(position && Math.hypot(position[0]-15.5, position[1]-64, position[2]-.5) <= 1.6);
    assert.equal(timeline.find(row => row.event === 'front-other-message')?.terminalSeen, false);
    receipt.wizard = { oneProfile: true, inputFields: Object.keys(form), sessionId };
    receipt.terminal = terminal;
    receipt.java = { position, oakAt: [15, 65, 0], bodyJoinCount: realm.log().split(`${player} joined the game`).length - 1 };
    assert.equal(receipt.java.bodyJoinCount, 1);
    await agent.whenIdle();
    await setup('stop');
    await until(() => realm.log().includes(`${player} left the game`), 'first body disconnected');
    await setup('configure', form);
    await until(async () => {
      const status = await setup('state');
      if (status.phase === 'failed') throw Error(`Reconnect failed: ${status.error}`);
      return status.phase === 'enabled' && realm.log().split(`${player} joined the game`).length === 3;
    }, 'quick setup reconnects the same identity');
    const reconnectedSessionId = (await readFile(join(profileData, 'session-id.txt'), 'utf8')).trim();
    assert.equal(reconnectedSessionId, sessionId);
    assert.equal(ctx.agents.get(reconnectedSessionId)?.session?.id, sessionId);
    receipt.wizard.reconnectedSessionId = reconnectedSessionId;
    await setup('stop');
  } finally {
    await ctx.fiber.dispose();
  }
}

let realm;
try {
  realm = await startRealm();
  await main(realm);
  receipt.passed = true;
} catch (error) {
  receipt.passed = false;
  receipt.error = String(error.stack ?? error);
  throw error;
} finally {
  await realm?.close();
  await writeFile(join(directory, 'result.json'), JSON.stringify(receipt, null, 2));
}
