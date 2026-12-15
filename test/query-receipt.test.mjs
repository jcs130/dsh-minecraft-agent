import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { ServerQueryLane } from 'agent-mc-world/extension';
import { readTextPage, renderToolTextPage } from 'agent-mc-world/client';
import { renderQueryReceipt, renderReceipt, mcpResultDecision } from '../src/harness-bridge.mjs';

const control = { requestId: 'run:call_fixture', barrierAfter: false, endTurnRequested: false };
const item = n => ({ itemId: 'task-' + n, title: '村庄公告 🐟 ' + n, journalState: 'open',
  nextCommand: '/journal ' + n, acceptCommand: '/accept ' + n });
const payload = count => ({ counts: { open: count }, items: Array.from({ length: count }, (_, i) => item(i)) });
function fixture(data) {
  const lane = new ServerQueryLane();
  let sends = 0;
  const result = lane.call({ query: 'journal' }, [{ id: 'journal', description: 'fixture', maxReplyParts: 16,
    command: () => '/journal', matchReply: () => ({ ok: true, data }) }],
  { generation: 'one', username: 'fixture', send() {
    sends++; lane.receive(JSON.stringify(data), 'one', 'fixture');
  } });
  return { result, lane, sends: () => sends };
}
function envelope(result) {
  return { content: [{ type: 'text', text: result.text }, { type: 'image', data: 'fixture' }],
    structuredContent: { control, execution: null, failed: false, ...result, blobs: [], events: [] } };
}
function show(name, result, options) {
  const value = envelope(result), before = structuredClone(value);
  const blocks = renderQueryReceipt(name, value, options);
  assert.deepEqual(value, before);
  assert.equal(blocks[1].type, 'image');
  assert.ok(blocks[0].text.indexOf(result.data.requestId) < blocks[0].text.indexOf(control.requestId));
  assert.ok(blocks[0].text.length <= options.budgetChars);
  return JSON.parse(blocks[0].text);
}
test('a 14k+ repeated MCP result fits 6500 characters with every typed field and the exact query ID', () => {
  const data = payload(34), { result, sends } = fixture(data);
  assert.ok(JSON.stringify(envelope(result).structuredContent).length > 14000);
  for (const name of ['mc_query','mymc_query']) {
    const view = show(name, result, { budgetChars: 6500, save: () => assert.fail('already fits') });
    assert.equal(view.data.requestId, result.data.requestId);
    assert.equal(view.data.phase, 'replied');
    assert.deepEqual(view.data.reply.data, data);
    assert.equal(view.data.reply.text, undefined);
    assert.deepEqual(view.control, control);
    assert.match(view.guidance, /已回复/);
    assert.equal(view.next_safe_read, undefined);
  }
  assert.equal(sends(), 1);
});
test('oversized receipt preserves an actionable row and every page via immutable reads without a second send', () => {
  const data = payload(113), { result, lane, sends } = fixture(data);
  assert.ok(JSON.stringify(envelope(result).structuredContent).length > 14000);
  const all = [], documents = new Map(), budgetChars = 1500;
  const save = text => { const handle = 'log:' + createHash('sha256').update(text).digest('hex');
    documents.set(handle, text); return handle; };
  let outcome = result;
  for (let n = 0; n < 50; n++) {
    const view = show(n ? 'mc_query_receipt' : 'mc_query', outcome, { budgetChars, save });
    assert.equal(view.data.requestId, result.data.requestId);
    assert.deepEqual(view.data.reply.data.counts, data.counts);
    assert.deepEqual(view.data.reply.data.items[0], item(all.length));
    let page = view.data;
    if (view.projection) {
      let next = view.next_safe_read, json = '';
      while (next) {
        assert.equal(next.tool, 'mc_read_text');
        const args = next.arguments;
        assert.equal(args.offset, json.length);
        const part = readTextPage(documents.get(args.handle), args.handle, { ...args, maxChars: 1024 });
        const projected = JSON.parse(renderToolTextPage({ structuredContent: { failed: false, data: part } },
          { budgetChars, toolPrefix: 'mc' }));
        json += projected.text;
        next = projected.meta.textPage.next;
      }
      page = JSON.parse(json);
    }
    all.push(...page.reply.data.items);
    if (!page.next_safe_read) break;
    assert.equal(page.next_safe_read.tool, 'mc_query_receipt');
    assert.deepEqual(page.next_safe_read.arguments, { requestId: result.data.requestId, offset: all.length });
    outcome = lane.readReceipt(page.next_safe_read.arguments);
  }
  assert.ok(documents.size > 1);
  assert.deepEqual(all, data.items);
  assert.equal(sends(), 1);
});
test('an enormous single row still shows identifiers and follows the SDK UTF-16 cursor exactly', () => {
  const data = payload(1);
  data.items[0].details = '🐟'.repeat(6000);
  const { result, lane, sends } = fixture(data);
  let archived;
  const first = show('mc_query', result, { budgetChars: 1500, save: raw => {
    archived = JSON.parse(raw); return 'log:' + 'b'.repeat(64);
  } });
  assert.deepEqual(first.data.reply.data.items, [item(0)]);
  assert.equal(first.projection.partialFirstItem, true);
  let json = archived.jsonChunk;
  while (archived.next_safe_read) {
    const next = archived.next_safe_read;
    assert.equal(next.tool, 'mc_query_receipt');
    assert.deepEqual(next.arguments, { requestId: result.data.requestId, offset: json.length });
    archived = show('mc_query_receipt', lane.readReceipt(next.arguments), { budgetChars: 6500 }).data;
    json += archived.jsonChunk;
  }
  assert.deepEqual(JSON.parse(json).reply.data, data);
  assert.equal(sends(), 1);
});
test('no server binding is invented when only a control ID exists', () => {
  const value = envelope({ text: 'not sent', data: { goal_completed: false } });
  const view = JSON.parse(renderQueryReceipt('mc_query', value)[0].text);
  assert.equal(view.data.requestId, undefined);
  assert.equal(view.control.requestId, control.requestId);
  assert.match(view.guidance, /无已确认/);
});
test('pending, busy, absent and failed lookups never adopt a host ID or repeat a query', async () => {
  const requestId = 'query-from-server', next_safe_read = { tool: 'mymc_query_receipt', arguments: { requestId } };
  for (const state of [{phase:'sent',next_safe_read}, {phase:'sent',busy:true,next_safe_read},
    {phase:'timeout'}, {phase:'cancelled'}, {phase:'send_failed'}, {found:false}]) {
    const view = show('mymc_query_receipt', { data: { requestId, outcomeUnknown: true, ...state } }, {budgetChars:1500});
    assert.equal(view.data.requestId, requestId);
    assert.deepEqual(view.data.next_safe_read, state.next_safe_read);
    if (!state.next_safe_read) assert.match(view.guidance, /未知/);
  }
  const value = envelope({ failed:true, data:{ requestId, phase:'replied', reply:{ok:false,text:'denied'} } });
  const failed = await mcpResultDecision({ name:'mc_query' }, { value }, () => assert.fail('expected failed receipt'));
  assert.equal(JSON.parse(failed.feedback[1].text).data.reply.ok, false);
  assert.equal(renderQueryReceipt('mc_observe', value), null);
  assert.equal(renderQueryReceipt('other_query', value), null);
  assert.equal(JSON.parse(renderReceipt(value)[0].text).control.requestId, control.requestId);
});
