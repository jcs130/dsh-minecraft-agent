import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import http from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { readPcm, toVoiceWav } from '../src/local-voice/pcm.mjs';
import { createLocalVoiceProducer } from '../src/local-voice/producer.mjs';
import { HOST, localPost } from '../src/local-voice/local-http.mjs';

function tone(seconds = 0.5) {
  const b = Buffer.alloc(44 + Math.round(44_100 * seconds) * 2);
  b.write('RIFF', 0);
  b.writeUInt32LE(b.length - 8, 4);
  b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(44_100, 24);
  b.writeUInt32LE(88_200, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36);
  b.writeUInt32LE(b.length - 44, 40);
  for (let i = 0; i < (b.length - 44) / 2; i++) {
    b.writeInt16LE(Math.round(12000 * Math.sin(i * 2 * Math.PI * 440 / 44100)), 44 + i * 2);
  }
  return b;
}

test('44.1 kHz to 48 kHz keeps duration and pitch', () => {
  const b = toVoiceWav(tone());
  const { pcm, rate, durationMs } = readPcm(b);
  assert.equal(rate, 48_000);
  assert.equal(durationMs, 500);
  let rising = 0;
  for (let i = 2; i < pcm.length; i += 2) {
    if (pcm.readInt16LE(i - 2) <= 0 && pcm.readInt16LE(i) > 0) rising++;
  }
  assert.ok(Math.abs(rising - 220) <= 1);
  assert.ok(toVoiceWav(b).equals(b));
});

test('truncated, open-ended, silent and out-of-bounds WAV input fails closed', () => {
  const invalid = tone();
  invalid.writeUInt32LE(0xffffffff, 40);
  for (const bad of [invalid, tone().subarray(0, 440), tone().fill(0, 44), tone(0.09), tone(30.01)]) {
    assert.throws(() => toVoiceWav(bad), /INVALID_WAV/);
  }
});

const route = '/api/voice-artifacts';
async function fixture(t) {
  const producer = await createLocalVoiceProducer();
  t.after(() => producer.close());
  const port = Number(new URL(producer.url).port);
  return (body, headers, path = route) => localPost(port, path, body, AbortSignal.timeout(3000), 1024 ** 2, headers);
}

test('foreign origin, host or referrer, non-json, invalid UUID and oversized input are refused', async t => {
  const post = await fixture(t);
  const body = { requestId: randomUUID(), text: 'local' };
  for (const headers of [{ Origin: 'null' }, { Origin: 'https://example.invalid' }, { Host: 'example.invalid' },
    { Referer: 'https://example.invalid/' }, { 'Sec-Fetch-Site': 'cross-site' }]) {
    assert.equal((await post(body, headers)).status, 403);
  }
  assert.equal((await post(body, {}, '/api/voice-artifacts/other')).status, 404);
  assert.equal((await post(body, { 'Content-Type': 'text/plain' })).status, 415);
  assert.equal((await post({ ...body, text: 'a'.repeat(5000) })).status, 413);
  for (const value of [{ ...body, requestId: 'wrong' }, { ...body, text: 'a'.repeat(91) },
    { ...body, text: ' ' }, { ...body, voice: 'wrong' }]) {
    assert.equal((await post(value)).status, 400);
  }
});

// Isolated test process only. Replace the fixed Nano request in memory and
// keep the producer itself on a real ephemeral loopback socket.
function fakeNano(t, delayed = false) {
  const original = http.request;
  let calls = 0;
  http.request = (options, receive) => {
    if (options.port !== 18945) return original(options, receive);
    assert.equal(options.hostname, HOST);
    assert.equal(options.path, '/v1/speak');
    calls++;
    const request = new EventEmitter();
    request.end = () => {
      if (delayed) {
        options.signal.addEventListener('abort', () => request.emit('error', Error('timeout')), { once: true });
      } else setTimeout(() => {
        receive(Object.assign(Readable.from([tone()]), { complete: true, statusCode: 200, headers: {} }));
      }, 30);
    };
    return request;
  };
  syncBuiltinESMExports();
  t.after(() => { http.request = original; syncBuiltinESMExports(); });
  return () => calls;
}

test('concurrent retries share one synthesis and conflicting requests do not run', async t => {
  const calls = fakeNano(t);
  const post = await fixture(t);
  const body = { requestId: randomUUID(), text: 'a'.repeat(90) };
  const [a, b] = await Promise.all([post(body), post(body)]);
  assert.equal(a.status, 200);
  assert.equal(b.status, 200);
  assert.ok(a.bytes.equals(b.bytes));
  assert.equal(a.headers['x-voice-audio-sha256'], createHash('sha256').update(a.bytes).digest('hex'));
  assert.equal(a.headers['x-voice-generation-complete'], 'null');
  assert.equal(a.headers['x-voice-artifact-id'], body.requestId);
  assert.equal((await post({ ...body, text: 'different' })).status, 409);
  assert.equal(calls(), 1);
});

test('a timeout stays attached to the ID without a second upstream request', async t => {
  const calls = fakeNano(t, true);
  const deadline = AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(AbortSignal, 'timeout', ms => deadline(ms === 25_000 ? 20 : ms));
  const post = await fixture(t);
  const body = { requestId: randomUUID(), text: 'test' };
  assert.equal((await post(body)).status, 504);
  assert.equal((await post(body)).status, 504);
  assert.equal(calls(), 1);
});
