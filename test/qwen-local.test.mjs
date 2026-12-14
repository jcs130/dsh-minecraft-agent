import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { test } from 'node:test';
import { createAssistantMessage, createToolResultMessage, createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm';
import * as packaged from '@jcs130/dsh-minecraft-agent/qwen-local';
import metadata from '@jcs130/dsh-minecraft-agent/package.json' with { type: 'json' };
import { apply, PROVIDER } from '../src/llm-qwen-local.ts';

const model = 'fixture-qwen';
const text = value => [{ type: 'text', text: value }];

function register(plugin, config) {
  let adapter;
  plugin({
    logger: { info() {} },
    llm: { registerAdapter(routes, value) {
      assert.deepEqual(routes, ['qwen-local']);
      adapter = value;
    } },
  }, config);
  return adapter;
}

async function capture(t, messages, apiKey) {
  let request;
  const adapter = register(apply, { apiKey, baseURL: 'http://127.0.0.1:8080/v1/', models: [{ id: model }] });
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'http://127.0.0.1:8080/v1/chat/completions');
    assert.equal(options.redirect, 'error');
    request = { body: JSON.parse(options.body), headers: new Headers(options.headers) };
    const event = { choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] };
    return new Response(`data: ${JSON.stringify(event)}\n\ndata: [DONE]\n\n`);
  });
  const chunks = await Array.fromAsync(adapter.stream({ provider: PROVIDER, model, messages }));
  assert.equal(chunks.at(-1).reason.kind, 'stop');
  assert.equal(request.body.stream, true);
  assert.equal(request.body.model, model);
  return request;
}

test('Qwen keeps DSH tool results tied to the original call and omits empty credentials', async t => {
  const id = ToolCallId('probe-83');
  const { body, headers } = await capture(t, [
    createUserMessage({ content: text('observe') }),
    createAssistantMessage({ source: { provider: PROVIDER, model },
      content: [{ type: 'tool-call', id, name: 'mc_observe', arguments: '{}' }] }),
    createToolResultMessage({ callId: id, content: text('observation'), isError: false }),
  ], '');
  assert.equal(headers.has('authorization'), false);
  assert.deepEqual(body.messages.map(m => m.role), ['user', 'assistant', 'tool']);
  assert.equal(body.messages[1].tool_calls[0].id, id);
  assert.deepEqual(body.messages[2], { role: 'tool', tool_call_id: id, content: 'observation' });
});

test('Qwen ships as a separate opt-in provider with a keyless loopback endpoint', async () => {
  const path = metadata.exports['./qwen-local'];
  assert.equal(path, './lib/plugins/llm-qwen-local.mjs');
  assert.ok(metadata.files.includes(path.slice(2)));
  assert.equal(metadata.exports['.'], './lib/plugins/mc-harness.mjs');
  assert.equal(packaged.DEFAULT_BASE_URL, 'http://127.0.0.1:8080/v1');
  const adapter = register(packaged.apply);
  const models = await adapter.listModels(PROVIDER);
  assert.deepEqual(models.map(m => m.id), ['qwen4-35b-a3b-balanced']);
  assert.equal(packaged.DEFAULT_API_KEY, '');
});

test('Qwen packaged transport rejects 307 without replaying the prompt or credentials', async t => {
  const requests = [];
  const server = createServer((req, res) => {
    requests.push(req.url);
    req.resume();
    if (req.url === '/v1/chat/completions') res.writeHead(307, { location: '/other' });
    res.end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const baseURL = `http://127.0.0.1:${server.address().port}/v1`;
  const adapter = register(packaged.apply, { baseURL, apiKey: 'fixture' });
  const messages = [createUserMessage({ content: text('probe') })];
  const chunks = adapter.stream({ provider: PROVIDER, model, messages, signal: AbortSignal.timeout(5000) });
  await assert.rejects(Array.fromAsync(chunks), { code: 'TRANSPORT' });
  assert.deepEqual(requests, ['/v1/chat/completions']);
});

test('Qwen preserves legacy nested tool results and explicit authentication', async t => {
  const { body, headers } = await capture(t, [{ role: 'user', content: [
    ...text('additional context'), { type: 'tool-result', toolCallId: 'old-call', content: [] },
  ] }], 'fixture');
  assert.equal(headers.get('authorization'), 'Bearer fixture');
  assert.deepEqual(body.messages, [
    { role: 'user', content: 'additional context' },
    { role: 'tool', tool_call_id: 'old-call', content: '(no output)' },
  ]);
});

test('Qwen rejects credentials and ambiguous suffixes in endpoint settings before registration', () => {
  for (const baseURL of ['https://u:private@example.invalid/v1', 'http://localhost/v1?token=private',
    'http://localhost/v1#private', 'file:///private', 'private']) {
    assert.throws(() => register(packaged.apply, { baseURL }), error =>
      error.code === 'INVALID_REQUEST' && !String(error).includes('private'));
  }
});

test('Qwen keeps endpoint paths, credentials and echoed upstream content out of diagnostics', async t => {
  const marker = 'fixture-private-value';
  const logs = [];
  let adapter, reply;
  const config = { baseURL: 'http://localhost:8080/' + marker, apiKey: marker, debug: true };
  packaged.apply({ logger: { info(line) { logs.push(line); } }, llm: {
    registerAdapter(_routes, value) { adapter = value; },
  } }, config);
  t.mock.method(console, 'log', line => logs.push(line));
  t.mock.method(globalThis, 'fetch', async (_url, options) => reply(options.headers.authorization));
  const stream = () => Array.fromAsync(adapter.stream({ provider: PROVIDER, model,
    messages: [createUserMessage({ content: text('observe') })] }));
  for (const [code, response] of [
    ['AUTH', echo => Response.json({ error: { message: echo } }, { status: 401 })],
    ['RATE_LIMIT', echo => Response.json({ error: { message: echo } }, { status: 429 })],
    ['CONTEXT_WINDOW_EXCEEDED', echo => Response.json({ error: {
      message: 'maximum context length exceeded ' + echo, code: 'context_length_exceeded',
    } }, { status: 400 })],
    ['TRANSPORT', echo => { throw new Error(echo); }],
    ['MALFORMED_RESPONSE', echo => new Response('data: ' + echo + '\n\n')],
    ['STREAM_CLOSED', echo => new Response(new ReadableStream({ start(c) { c.error(new Error(echo)); } }))],
  ]) {
    reply = response;
    await assert.rejects(stream(), error => {
      assert.equal(error.code, code);
      assert.equal(error.cause, undefined);
      assert.ok(!String(error).includes(marker) && !JSON.stringify(error).includes(marker));
      return true;
    });
  }
  reply = echo => new Response('data: ' + JSON.stringify({ choices: [{ finish_reason: echo }] }) + '\n\ndata: [DONE]\n\n');
  const finish = (await stream()).at(-1);
  assert.equal(finish.reason.failure.code, 'UNKNOWN_FINISH_REASON');
  assert.ok(!JSON.stringify([finish, logs]).includes(marker));
});
