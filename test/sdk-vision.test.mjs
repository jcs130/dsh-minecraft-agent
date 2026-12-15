import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Context } from '@deepseek-ai/cordis';
import LocalAttachmentStore from '@deepseek-ai/dsh-attachment-local';
import { createAssistantMessage, createToolResultMessage, ToolCallId } from '@deepseek-ai/dsh-llm';
import { renderReceipt } from '../src/harness-bridge.mjs';
import { capBlocks } from '../src/harness-budget.mjs';
import { verifiedLocalVision } from '../src/harness-vision.mjs';
import { apply, PROVIDER } from '../src/llm-qwen-local.ts';

const baseURL = 'http://127.0.0.1:8080/v1';
const model = 'fixture-vision';
const config = { provider: PROVIDER, model, vision: { enabled: true, baseURL } };
const props = { model_alias: model, modalities: { vision: true } };
const store = { admitPromptContent() { throw Error('unused'); }, readImage() {} };
const img = { type: 'image', mimeType: 'image/png',
  data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=' };
const receipt = { content: [{ type: 'text', text: 'observed' }, img],
  structuredContent: { text: 'observed', execution: { id: 'unchanged' }, hostNotice: 'original' } };

test('vision is opt-in for the configured local route with an available attachment service', async () => {
  let calls = 0;
  const fetchImpl = () => { calls++; return Response.json(props); };
  const cases = [{}, { ...config, provider: 'other' }, { ...config, model: ' ' },
    ...['https://example.org/v1', 'http://127.0.0.1:8080/v1?raw', 'http://name@localhost/v1',
      'http://127.0.0.1.example.org/v1', 'http://127.0.0.1:8080/private', 'http://localhost/v1#/props']
      .map(baseURL => ({ ...config, vision: { enabled: true, baseURL } }))];
  for (const value of cases) {
    const vision = await verifiedLocalVision(value, { attachments: store, fetchImpl });
    assert.equal(vision.enabled, false);
    assert.equal(vision.accepts('image/png'), false);
  }
  assert.equal((await verifiedLocalVision(config, { fetchImpl })).reason, 'no-attachments');
  assert.equal((await verifiedLocalVision(config, { attachments: store, fetchImpl,
    signal: AbortSignal.abort() })).enabled, false);
  assert.equal(calls, 0);
});

test('a missing capability, a mismatched model or an unavailable server preserves text and body receipts', async () => {
  for (const fetchImpl of [
    async () => Response.json({ ...props, model_alias: model + '-other' }),
    async () => Response.json({ ...props, modalities: { vision: 'true' } }),
    async () => Response.json({ model_alias: model }),
    async () => new Response(null, { status: 503 }),
    async () => { throw Error('not available'); },
  ]) {
    const vision = await verifiedLocalVision(config, { attachments: store, fetchImpl });
    assert.equal(vision.enabled, false);
    const projected = await vision.admit(receipt);
    assert.equal(projected.structuredContent.execution, receipt.structuredContent.execution);
    assert.match(projected.structuredContent.hostNotice, /original.*\n.*没有.*图像/);
    assert.equal(JSON.stringify(projected).includes(img.data), false);
    const plain = { content: [{ type: 'text', text: 'direct' }] };
    assert.equal(await vision.admit(plain), plain);
  }
});

test('a real DSH attachment carries an MCP PNG through the receipt renderer into the local Qwen wire request', async t => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-vision-'));
  const root = new Context();
  const plugin = await root.plugin(LocalAttachmentStore, { dshHome }).await();
  t.after(async () => { await plugin.dispose(); await rm(dshHome, { recursive: true, force: true }); });
  const attachments = root.get('attachments');
  const calls = [];
  const vision = await verifiedLocalVision(config, { attachments, fetchImpl: async (url, req) => {
    calls.push([url, req.redirect, req.credentials, req.headers]);
    return Response.json(props);
  } });
  assert.deepEqual(calls, [['http://127.0.0.1:8080/props', 'error', 'omit', undefined]]);
  assert.equal(vision.accepts('image/png'), true);
  assert.equal(vision.accepts('image/jpeg'), false);
  const value = await vision.admit(receipt);
  assert.equal(value.structuredContent, receipt.structuredContent);
  const blocks = capBlocks(renderReceipt(value), 800);
  assert.equal(blocks[1].type, 'image');
  assert.ok(blocks[1].attachment.attachmentId);
  assert.equal(JSON.stringify(value).includes(img.data), false);
  const id = ToolCallId('vision-test');
  const messages = [
    createAssistantMessage({ source: { provider: PROVIDER, model },
      content: [{ type: 'tool-call', id, name: 'mc_visual', arguments: '{}' }] }),
    createToolResultMessage({ callId: id, content: blocks, isError: false }),
  ];
  let adapter, wire;
  apply({ get: name => root.get(name), logger: { info() {} }, llm: { registerAdapter(_routes, service) {
    adapter = service;
  } } }, { baseURL, models: [{ id: model }] });
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    wire = { url, body: JSON.parse(options.body) };
    return new Response('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
  });
  await Array.fromAsync(adapter.stream({ provider: PROVIDER, model, messages }));
  assert.equal(wire.url, baseURL + '/chat/completions');
  const tool = wire.body.messages.at(-1);
  assert.equal(tool.tool_call_id, id);
  assert.equal(tool.content[1].type, 'image_url');
  // The durable attachment service can normalize input PNG bytes to WebP.
  const saved = await attachments.readImage(blocks[1].attachment);
  assert.equal(tool.content[1].image_url.url, 'data:' + saved.ref.mediaType + ';base64,' +
    Buffer.from(saved.data).toString('base64'));
  const bad = await vision.admit({ ...receipt, content: [{ ...img, data: 'bad!' }] });
  assert.match(bad.structuredContent.hostNotice, /没有.*图像/);
  assert.equal(bad.structuredContent.execution, receipt.structuredContent.execution);
});
