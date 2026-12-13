import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import {
  listDshModels,
  createSystem1CombatLoop,
  createCustomDecisionPort,
  createSystem1Port,
} from '../src/harness-system1.mjs';

const sampleInput = {
  state: { health: 20, hunger: 18, threat: 'none' },
  questions: {
    route: {
      type: 'choice',
      instructions: 'Pick safest next route.',
      criteria: {
        north: 'Open plains toward shelter',
        cave: 'Dark cave entrance',
        inspect: 'Look closer first',
      },
    },
  },
};

test('listDshModels enumerates healthy providers for System 2 selection and isolates throwing ones', async () => {
  const models = await listDshModels({
    llm: {
      listProviders: () => [
        { id: 'deepseek', label: 'DeepSeek 官方' },
        { id: 'broken-provider', label: 'Broken' },
        { id: 'local', name: 'Ollama Local' },
      ],
      listModels: async id => {
        if (id === 'broken-provider') throw Error('Provider down');
        if (id === 'deepseek') return [{ id: 'deepseek-chat', name: 'DeepSeek Chat' }];
        return [{ id: 'qwen2.5:7b' }];
      },
    },
  });
  assert.deepEqual(models, [
    { provider: 'deepseek', providerLabel: 'DeepSeek 官方', model: 'deepseek-chat', modelLabel: 'DeepSeek Chat' },
    { provider: 'local', providerLabel: 'Ollama Local', model: 'qwen2.5:7b', modelLabel: 'qwen2.5:7b' },
  ]);
});

test('System 1 refuses generic models, missing SDK and protocol mismatches', () => {
  const settings={endpoint:'https://example.org/v1/systemone',model:'StartLux-Decision-v1.1-2B-Instant'};
  for(const model of ['gpt-4.1-mini','deepseek-chat','',undefined])
    assert.throws(()=>createCustomDecisionPort({settings:{...settings,model}}), /dedicated/);
  assert.throws(()=>createCustomDecisionPort({settings,coreDecisions:{}}),/createDecisionPort/);
  assert.throws(()=>createCustomDecisionPort({settings:{...settings,endpoint:'https://example.org'}}),/systemone/);
  const config={system1:{...settings,mode:'custom'}};
  const decisions=createSystem1Port({config});
  const loop=createSystem1CombatLoop({config,decisions,runtime:{hostTactics(){}},
    coreDecisions:{HostCombatDriver:class {constructor(get){Object.assign(this,get().hostDecisions.combat)}}}});
  assert.equal(loop.mode,'shadow');assert.equal(loop.timeoutMs,2000);
});

test('createCustomDecisionPort supports native Jev-style, OpenAI Chat, and OpenAI Responses endpoints', async () => {
  const seen = [];
  const reported = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    seen.push({ url: req.url, auth: req.headers.authorization, body });
    if (req.url === '/v1/systemone') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        model: 'jev-latest',
        answers: {
          route: {
            type: 'choice',
            choice: 'cave',
            confidence: 0.78,
            probabilities: { north: 0.11, cave: 0.78, inspect: 0.11 },
          },
        },
        usage: { input_tokens: 40, output_tokens: 8, cached_input_tokens: 0 },
      }));
      return;
    }
    if (req.url === '/v1/chat/completions') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        model: body.model,
        choices: [{ finish_reason: 'stop', message: { content: '{"answers":{"route":{"choice":"north","confidence":0.9}}}' } }],
        usage: { prompt_tokens: 50, completion_tokens: 12 },
      }));
      return;
    }
    if (req.url === '/v1/responses') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        status: 'completed',
        model: body.model,
        output: [{ type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: '{"answers":{"route":{"choice":"inspect","confidence":0.7}}}' }] }],
        usage: { input_tokens: 60, output_tokens: 15 },
      }));
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const portNum = server.address().port;
  try {
    const { createDecisionPort } = await import('agent-mc-world/decisions');
    const nativePort = createCustomDecisionPort({
      settings: {
        protocol: 'native',
        endpoint: `http://127.0.0.1:${portNum}/v1/systemone`,
        model: 'jev-latest',
        timeoutMs: 1200,
      },
      coreDecisions: { createDecisionPort },
      metrics: { report: e => reported.push(e) },
    });
    const nativeRes = await nativePort.request(sampleInput);
    assert.equal(nativeRes.answers.route.choice, 'cave');

    const chatPort = createCustomDecisionPort({
      settings: {
        protocol: 'openai-chat',
        endpoint: `http://127.0.0.1:${portNum}/v1/chat/completions`,
        model: 'jev-latest',
        apiKeyEnv: 'TEST_SYS1_KEY',
        timeoutMs: 1200,
      },
      secret: name => (name === 'TEST_SYS1_KEY' ? 'fixture-token' : ''),
      metrics: { report: e => reported.push(e) },
    });
    const chatRes = await chatPort.request(sampleInput);
    assert.equal(chatRes.answers.route.choice, 'north');
    assert.equal(seen[1].auth, 'Bearer fixture-token');
    assert.equal(reported.some(e => e.role === 'system1' && e.outcome === 'success'), true);

    const respPort = createCustomDecisionPort({
      settings: {
        protocol: 'openai-responses',
        endpoint: `http://127.0.0.1:${portNum}/v1/responses`,
        model: 'jev-latest',
        timeoutMs: 1200,
      },
    });
    const respRes = await respPort.request(sampleInput);
    assert.equal(respRes.answers.route.choice, 'inspect');

    assert.throws(() => createCustomDecisionPort({
      settings: { protocol: 'native', endpoint: 'ftp://invalid.test/decide' },
      coreDecisions: { createDecisionPort },
    }), /Invalid System 1 endpoint URL/);
  } finally {
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(resolve));
  }
});

test('createSystem1Port returns undefined by default / off and enables dedicated port only in custom mode', async () => {
  assert.equal(createSystem1Port({ config: { provider: 'p', model: 'm' } }), undefined);
  assert.equal(createSystem1Port({ config: { provider: 'p', model: 'm', system1: { mode: 'off' } } }), undefined);

  const server = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      model: 'jev-dev',
      choices: [{ finish_reason: 'stop', message: { content: '{"answers":{"route":{"choice":"north","confidence":0.85}}}' } }],
    }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const portNum = server.address().port;
  try {
    const port = createSystem1Port({
      config: {
        provider: 'p',
        model: 'm',
        system1: {
          mode: 'custom',
          protocol: 'openai-chat',
          endpoint: `http://127.0.0.1:${portNum}/v1/chat/completions`,
          model: 'jev-dev',
          timeoutMs: 1200,
        },
      },
    });
    const res = await port.request(sampleInput);
    assert.equal(res.answers.route.choice, 'north');
  } finally {
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(resolve));
  }
});
