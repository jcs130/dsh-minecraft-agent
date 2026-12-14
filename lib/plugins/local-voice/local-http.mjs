import { request } from 'node:http';

// Direct numeric loopback only. No redirects, environment proxy, cookies,
// credential discovery or automatic retries.
export const HOST = '127.0.0.1';
export function localPost(port, path, json, signal, limit, headers = {}) {
  const data = Buffer.from(JSON.stringify(json));
  return new Promise((resolve, reject) => {
    const req = request({ hostname: HOST, port, path, method: 'POST', agent: false, signal,
      headers: { 'Content-Type': 'application/json', 'Content-Length': data.length, ...headers },
    }, res => {
      res.on('error', reject);
      const chunks = [];
      let n = 0;
      res.on('data', chunk => {
        n += chunk.length;
        if (n > limit) return res.destroy(Error('TOO_LARGE'));
        chunks.push(chunk);
      });
      res.on('end', () => {
        if (!res.complete) return reject(Error('INCOMPLETE_RESPONSE'));
        resolve({ status: res.statusCode, headers: res.headers, bytes: Buffer.concat(chunks) });
      });
    });
    req.on('error', reject);
    req.end(data);
  });
}
