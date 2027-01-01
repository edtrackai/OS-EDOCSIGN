import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import express from 'express';
import { expect, it } from 'vitest';
import { HTTP_SERVER_LIMITS, serve } from '../server.js';

const compose = readFileSync(new URL('../../compose.production.example.yaml', import.meta.url), 'utf8');
const proxyConfig = compose.split('    content: |\n')[1]!.split('\nvolumes:')[0]!
  .split('\n').map(line => line.slice(6)).join('\n');
const upstreamIdle = Number(/keepalive (\d+)s/.exec(proxyConfig)?.[1]) * 1000;

it('keeps upstream connections alive longer than the production proxy', () => {
  expect(upstreamIdle).toBeGreaterThan(0);
  expect(HTTP_SERVER_LIMITS.keepAliveMs).toBeGreaterThan(upstreamIdle);
});

it.skipIf(process.env.TEST_CADDY !== '1')('serves eighty ordinary visitors and POSTs across proxy idle pauses', async () => {
  const app = express();
  app.set('trust proxy', 1);
  app.get('/page', async (_, response) => {
    await delay(100);
    response.type('html').send('<p>Page</p>');
  });
  app.post('/submit', express.text(), (request, response) => response.send(request.body));
  const service = await serve(app, 0, { ping: async () => {}, close: async () => {} },
    { start() {}, async stop() {} }, { info() {}, warn() {}, error() {} });
  const listener = createServer();
  await new Promise<void>(resolve => listener.listen(0, '127.0.0.1', resolve));
  const address = listener.address();
  const upstream = service.server.address();
  if (!address || typeof address === 'string' || !upstream || typeof upstream === 'string') throw new Error('Missing TCP port');
  const origin = `http://127.0.0.1:${address.port}`;
  await new Promise<void>((resolve, reject) => listener.close(error => error ? reject(error) : resolve()));
  const name = `osd-proxy-test-${randomUUID()}`;
  const config = proxyConfig.replace('${BASE_URL:?Set BASE_URL}', origin).replace('app:3000', `127.0.0.1:${upstream.port}`);
  const caddy = spawn('docker', ['run', '--rm', '-i', '--network', 'host', '--name', name,
    'caddy:2', 'caddy', 'run', '--config', '/dev/stdin', '--adapter', 'caddyfile'], { stdio: ['pipe', 'ignore', 'pipe'] });
  let logs = '', ended=false;
  const stopped=new AbortController();
  const end=()=>{ended=true;stopped.abort();};
  caddy.once('exit',end).once('error',end);
  caddy.stderr.setEncoding('utf8').on('data', chunk => { logs += chunk; });
  caddy.stdin.on('error', () => {});
  caddy.stdin.end(config);
  const request = (path: string, init?: RequestInit) => fetch(origin + path, { ...init, signal: AbortSignal.timeout(3000) });
  try {
    let ready = false;
    const deadline=performance.now()+30_000;
    while (!ended && performance.now()<deadline) {
      const remaining=Math.max(1,Math.ceil(deadline-performance.now()));
      try { ready=(await fetch(origin+'/page',{signal:AbortSignal.any([stopped.signal,AbortSignal.timeout(Math.min(3000,remaining))])})).ok; } catch { /* Await proxy startup. */ }
      if (ready || ended || performance.now()>=deadline) break;
      try { await delay(Math.min(100,Math.max(0,deadline-performance.now())),undefined,{signal:stopped.signal}); } catch { /* Container ended. */ }
    }
    expect(ready, `Caddy did not start. ${logs}`).toBe(true);
    const pages = await Promise.all(Array.from({ length: 80 }, async () => {
      const response = await request('/page');
      return [response.status, await response.text()];
    }));
    expect(pages).toEqual(Array.from({ length: 80 }, () => [200, '<p>Page</p>']));
    for (const pause of [0, upstreamIdle - 1000, upstreamIdle + 1000]) {
      await delay(pause);
      const response = await request('/submit', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: 'signed' });
      expect(response.status).toBe(200);
      expect(await response.text()).toBe('signed');
    }
  } finally {
    try { execFileSync('docker', ['rm', '-f', name], { stdio: 'ignore', timeout: 5000 }); }
    finally { caddy.kill(); await service.close(); }
  }
}, 75_000);
