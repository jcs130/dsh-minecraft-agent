import test from 'node:test';
import assert from 'node:assert/strict';
import { viewerPhase } from '../src/harness-lifecycle.mjs';

test('spectator gets one public phase per admitted turn, not private model or tool data', () => {
  const sent = [];
  const phase = viewerPhase({ publishAgentActivity: r => sent.push(r) });
  phase.ended(8, { kind: 'completed' });
  phase.admitted(9);
  phase.admitted(9);
  phase.ended(9, { kind: 'error', error: { message: 'private' } });
  phase.admitted(9);
  phase.admitted(10);
  phase.ended(9, { kind: 'completed' });
  phase.ended(10, { kind: 'blocked', text: 'private' });
  assert.deepEqual(sent.map(r => [r.round,r.status]), [[9,'running'],[9,'failed'],[10,'running'],[10,'unknown']]);
  for (const row of sent) {
    assert.equal(row.id, 'current-phase');
    assert.equal(row.kind, 'phase');
    assert.equal(row.source, 'system2');
    assert.ok(Number.isFinite(Date.parse(row.at)));
    assert.deepEqual(Object.keys(row).sort(), ['at','id','kind','round','source','status','title']);
    assert.doesNotMatch(row.title, /private/);
  }
});

test('stale rounds and late shutdown events cannot replace the active viewer phase', () => {
  const sent = [];
  const phase = viewerPhase({ publishAgentActivity: r => sent.push(r.status) });
  phase.admitted('payload');
  phase.admitted(5);
  phase.ended(5, {kind:'completed'});
  phase.admitted(6);
  phase.admitted(4);
  phase.close(); phase.close();
  phase.ended(6, {kind:'completed'}); phase.admitted(7);
  assert.deepEqual(sent, ['running','completed','running','cancelled']);
});

test('unsupported, failing or disconnected viewers cannot interrupt the host', async () => {
  for (const runtime of [{}, {publishAgentActivity() { throw Error('offline'); }},
    {publishAgentActivity: async () => { throw Error('offline'); }}]) {
    const phase = viewerPhase(runtime);
    phase.admitted(1);
    phase.ended(1, {kind:'max-tokens'});
    phase.close();
  }
  await new Promise(resolve => setImmediate(resolve));
});
