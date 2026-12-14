// Nano returns mono PCM16 WAV at 44.1 kHz. Reject unknown/truncated or
// unbounded streams. A complete container is not proof the whole line was said.
const RATE = 48_000;
export const MAX_WAV = 44 + RATE * 2 * 30;
function requireValid(ok) {
  if (!ok) throw Error('INVALID_WAV');
}

export function readPcm(b) {
  requireValid(Buffer.isBuffer(b) && b.length >= 44 && b.length <= 4 * 1024 * 1024
    && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WAVE'
    && b.readUInt32LE(4) + 8 === b.length);
  let rate, pcm;
  for (let p = 12; p < b.length;) {
    requireValid(p + 8 <= b.length);
    const tag = b.toString('latin1', p, p + 4);
    const n = b.readUInt32LE(p + 4);
    p += 8;
    requireValid(p + n + (n % 2) <= b.length);
    if (tag === 'fmt ') {
      requireValid(!rate && n >= 16 && b.readUInt16LE(p) === 1 && b.readUInt16LE(p + 2) === 1);
      rate = b.readUInt32LE(p + 4);
      requireValid((rate === 44_100 || rate === RATE) && b.readUInt32LE(p + 8) === rate * 2
        && b.readUInt16LE(p + 12) === 2 && b.readUInt16LE(p + 14) === 16);
    }
    if (tag === 'data') {
      requireValid(rate && !pcm && n % 2 === 0 && n >= rate * 0.2 && n <= rate * 60);
      pcm = b.subarray(p, p + n);
    }
    p += n + (n % 2);
  }
  requireValid(pcm);
  let low = 32767, high = -32768;
  for (let i = 0; i < pcm.length; i += 2) {
    const sample = pcm.readInt16LE(i);
    low = Math.min(low, sample);
    high = Math.max(high, sample);
  }
  requireValid(high - low >= 64);
  return { rate, pcm, durationMs: pcm.length * 500 / rate };
}

// Rational 160:147 upsampling with a normalized windowed-sinc filter.
const sinc = t => t === 0 ? 1 : Math.sin(Math.PI * t) / (Math.PI * t);
const kernels = Array.from({ length: 160 }, (_, phase) => {
  const weights = Float64Array.from({ length: 32 }, (_, j) => {
    const t = j - 15 - phase / 160;
    return sinc(t) * sinc(t / 16);
  });
  const sum = weights.reduce((a, b) => a + b, 0);
  return weights.map(x => x / sum);
});

export function toVoiceWav(nano) {
  const { rate, pcm } = readPcm(nano);
  const samples = Math.round((pcm.length / 2) * RATE / rate);
  const out = Buffer.alloc(44 + samples * 2);
  out.write('RIFF', 0);
  out.writeUInt32LE(out.length - 8, 4);
  out.write('WAVEfmt ', 8);
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20);
  out.writeUInt16LE(1, 22);
  out.writeUInt32LE(RATE, 24);
  out.writeUInt32LE(RATE * 2, 28);
  out.writeUInt16LE(2, 32);
  out.writeUInt16LE(16, 34);
  out.write('data', 36);
  out.writeUInt32LE(samples * 2, 40);
  if (rate === RATE) pcm.copy(out, 44);
  else for (let i = 0; i < samples; i++) {
    const phase = kernels[(i * 147) % 160];
    const base = Math.floor(i * 147 / 160) - 15;
    let sum = 0;
    for (let j = 0; j < phase.length; j++) {
      const k = (base + j) * 2;
      if (k >= 0 && k < pcm.length) sum += pcm.readInt16LE(k) * phase[j];
    }
    out.writeInt16LE(Math.min(32767, Math.max(-32768, Math.round(sum))), 44 + i * 2);
  }
  readPcm(out);
  return out;
}
