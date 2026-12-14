import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { localPost, HOST } from './local-http.mjs';
import { MAX_WAV, toVoiceWav } from './pcm.mjs';

const sha = b => createHash('sha256').update(b).digest('hex');
const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const fail = (status, code) => ({ status, code });

async function synthesize(text, lifetime) {
  const deadline = AbortSignal.timeout(25_000);
  const signal = AbortSignal.any([deadline, lifetime]);
  try {
    const raw = await localPost(18945, '/v1/speak',
      { text, stream: false, split: false, voice: 'cormy' }, signal, 4 * 1024 * 1024);
    if (raw.status === 401 || raw.status === 403) return fail(502, 'NANO_AUTH_REQUIRED');
    if (raw.status !== 200) return fail(502, 'NANO_HTTP_' + raw.status);
    const complete = raw.headers['x-voice-generation-complete'];
    if (complete === 'false') return fail(502, 'NANO_INCOMPLETE');
    const wav = toVoiceWav(raw.bytes);
    signal.throwIfAborted();
    return { wav, hash: sha(wav), complete: complete === 'true' ? 'true' : 'null' };
  } catch (err) {
    if (deadline.aborted) return fail(504, 'NANO_TIMEOUT');
    return fail(502, err.message === 'INVALID_WAV' ? 'INVALID_WAV' : 'NANO_UNAVAILABLE');
  }
}

function reject(res, status, code) {
  if (res.destroyed || res.headersSent) return;
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', connection: 'close' });
  res.end(JSON.stringify({ error: code }));
}

/** One short-lived local session. All accepted IDs retain their outcome or
 * failure until close. At capacity reject new IDs instead of evicting evidence. */
export async function createLocalVoiceProducer() {
  const lifetime = new AbortController();
  const entries = new Map();
  let origin, authority, closing;
  let reserved = 0, running = 0;
  async function serve(req, res) {
    const { headers: h } = req;
    if (req.socket.remoteAddress !== HOST || req.socket.localAddress !== HOST || h.host !== authority
        || (h.origin !== undefined && h.origin !== origin)
        || (h['sec-fetch-site'] !== undefined && h['sec-fetch-site'] !== 'same-origin')
        || (h.referer !== undefined && !h.referer.startsWith(origin + '/'))) {
      return reject(res, 403, 'LOCAL_ONLY');
    }
    if (req.url !== '/api/voice-artifacts') return reject(res, 404, 'ROUTE');
    if (req.method !== 'POST') return reject(res, 405, 'POST_REQUIRED');
    if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(h['content-type'] ?? '') || h['content-encoding']) {
      return reject(res, 415, 'JSON_REQUIRED');
    }
    if (Number(h['content-length']) > 4096) return reject(res, 413, 'BODY_TOO_LARGE');
    const chunks = [];
    let size = 0;
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      size += chunk.length;
      if (size > 4096) return reject(res, 413, 'BODY_TOO_LARGE');
      chunks.push(chunk);
    }
    let data;
    try { data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))); }
    catch { return reject(res, 400, 'BAD_JSON'); }
    const { requestId, text } = data ?? {};
    if (typeof requestId !== 'string' || !uuid.test(requestId) || typeof text !== 'string'
        || !text.trim() || !text.isWellFormed() || /[\x00-\x1f\x7f]/u.test(text) || Array.from(text).length > 90
        || Object.keys(data).length !== 2) return reject(res, 400, 'INVALID_REQUEST');
    const digest = sha(text);
    let entry = entries.get(requestId);
    const replay = !!entry;
    if (entry && entry.digest !== digest) return reject(res, 409, 'ID_CONFLICT');
    if (!entry) {
      if (running >= 4 || reserved + MAX_WAV > 64 * 1024 * 1024 || entries.size >= 512) {
        return reject(res, 503, 'PRODUCER_BUSY');
      }
      running++;
      reserved += MAX_WAV;
      const result = synthesize(text, lifetime.signal).then(outcome => {
        running--;
        reserved += (outcome.wav?.length ?? 0) - MAX_WAV;
        return outcome;
      });
      entry = { digest, result };
      entries.set(requestId, entry);
    }
    const outcome = await entry.result;
    if (!outcome.wav) return reject(res, outcome.status, outcome.code);
    if (res.destroyed) return;
    res.writeHead(200, { 'Content-Type': 'audio/wav', 'Content-Length': outcome.wav.length,
      'Cache-Control': 'no-store', 'Cross-Origin-Resource-Policy': 'same-origin',
      'X-Voice-Artifact-Id': requestId, 'X-Voice-Audio-Sha256': outcome.hash,
      'X-Voice-Generation-Complete': outcome.complete, 'X-Local-Replay': String(replay) });
    res.end(outcome.wav);
  }
  const server = createServer({ headersTimeout: 5000, requestTimeout: 7000,
    connectionsCheckingInterval: 1000, keepAliveTimeout: 2000, maxHeaderSize: 8192 },
  (req, res) => { void serve(req, res).catch(() => reject(res, 400, 'REQUEST_FAILED')); });
  server.maxConnections = 16;
  server.listen(0, HOST);
  await once(server, 'listening');
  authority = HOST + ':' + server.address().port;
  origin = 'http://' + authority;
  return { url: origin, close() {
    return closing ??= new Promise(resolve => {
      lifetime.abort();
      server.close(() => { entries.clear(); resolve(); });
      server.closeAllConnections();
    });
  } };
}
