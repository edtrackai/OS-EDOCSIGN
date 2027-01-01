import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type RequestOptions } from 'node:https';
import type { IncomingMessage } from 'node:http';
import { tmpdir } from 'node:os';
import { createServer as createTcpServer, type Socket } from 'node:net';
import { join } from 'node:path';
import { createSecureContext } from 'node:tls';
import { verifyWebhook } from '../../../examples/outside-client/client.mjs';
import { fixture } from './fake.js';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { defaultTransport, deliverToAddresses } from '../network.js';

const local = vi.hoisted(() => ({ port: 0, silentPort: 0, ca: Buffer.alloc(0), requests: 0, slowReceived: undefined as (() => void) | undefined, attempts: [] as string[] }));
// Redirect only the socket in this test to an ephemeral local TLS server.
vi.mock('node:https', async importOriginal => {
  const actual = await importOriginal<typeof import('node:https')>();
  return {
    ...actual,
    request: (options: RequestOptions, callback: (res: IncomingMessage) => void) => {
      expect(['127.0.0.1', '2606:4700::1111', '8.8.8.8', '1.1.1.1']).toContain(options.hostname);
      local.attempts.push(options.hostname!);
      expect(options.port).toBe(443);
      expect(options.agent).toBe(false);
      return actual.request({ ...options, hostname: '127.0.0.1',
        port: options.hostname === '2606:4700::1111' ? local.silentPort : local.port, ca: local.ca }, callback);
    },
  };
});

let directory: string;
let server: ReturnType<typeof createServer>;
let silent: ReturnType<typeof createTcpServer>;
const silentSockets = new Set<Socket>();
let pauseHandshake: (() => Promise<void>) | undefined;
let receivedHeaders: IncomingMessage['headers'] | undefined;
beforeAll(async () => {
  directory = mkdtempSync(join(tmpdir(), 'webhook-tls-'));
  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-subj', '/CN=example.com', '-addext', 'subjectAltName=DNS:example.com',
    '-keyout', join(directory, 'key.pem'), '-out', join(directory, 'cert.pem'),
  ], { stdio: 'ignore' });
  local.ca = readFileSync(join(directory, 'cert.pem'));
  const key = readFileSync(join(directory, 'key.pem'));
  const context = createSecureContext({ key, cert: local.ca });
  server = createServer({
    key, cert: local.ca,
    SNICallback: (_name, callback) => {
      if (pauseHandshake) void pauseHandshake().then(() => callback(null, context), callback);
      else callback(null, context);
    },
  }, (req, res) => {
    local.requests++;
    if (req.url === '/hooks') { receivedHeaders = req.headers; res.writeHead(204); res.end(); return; }
    if (req.url === '/slow') { local.slowReceived?.(); return; }
    if (req.url === '/patient') {
      const timer = setTimeout(() => { res.writeHead(204); res.end(); }, 6500);
      res.once('close', () => clearTimeout(timer));
      return;
    }
    if (req.url === '/oversized-headers') {
      res.writeHead(200, { 'x-large': 'x'.repeat(32 * 1024) });
      res.end();
      return;
    }
    if (req.url === '/headers-only') {
      res.writeHead(200);
      res.flushHeaders();
      return;
    }
    if (req.url === '/endless') {
      res.writeHead(200);
      // Exceed the cap and never end the response. No timer is needed.
      for(let i=0;i<9;i++)res.write(Buffer.alloc(8192));
      return;
    }
    res.writeHead(302, { location: 'https://127.0.0.1/' });
    res.end();
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing test address');
  local.port = address.port;
  silent = createTcpServer(socket => {
    silentSockets.add(socket);
    socket.on('close', () => silentSockets.delete(socket));
    socket.on('error', () => {});
  });
  await new Promise<void>(resolve => silent.listen(0, '127.0.0.1', resolve));
  const silentAddress = silent.address();
  if (!silentAddress || typeof silentAddress === 'string') throw new Error('Missing silent test address');
  local.silentPort = silentAddress.port;
});

afterAll(async () => {
  if (server) {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
  if (silent) {
    for (const socket of silentSockets) socket.destroy();
    await new Promise<void>(resolve => silent.close(() => resolve()));
  }
  if (directory) rmSync(directory, { recursive: true, force: true });
});

function send(path: string, hostname = 'example.com', signal = new AbortController().signal) {
  return defaultTransport({
    url: new URL('https://' + hostname + path),
    address: { address: '127.0.0.1', family: 4 },
    headers: {}, body: Buffer.from('{}'), signal,
  });
}

it('verifies the original hostname against the trusted certificate', async () => {
  await expect(send('/', 'wrong.example.com')).rejects.toMatchObject({ code: 'ERR_TLS_CERT_ALTNAME_INVALID' });
});

it('returns a redirect without following it', async () => {
  const before = local.requests;
  await expect(send('/')).resolves.toBe(302);
  expect(local.requests).toBe(before + 1);
});

it('aborts a slow response', async () => {
  const controller = new AbortController();
  local.slowReceived=()=>controller.abort();
  try {
    await expect(send('/slow','example.com',controller.signal)).rejects.toMatchObject({code:'ABORT_ERR'});
  } finally { local.slowReceived=undefined; }
});

it('caps an endless response', async () => {
  await expect(send('/endless')).resolves.toBe(200);
});

it('bounds a silent connection and falls back to the next checked address', async () => {
  const before = local.attempts.length;
  const requests = local.requests;
  await expect(deliverToAddresses(defaultTransport, {
    url: new URL('https://example.com/'), headers: {}, body: Buffer.from('{}'),
    signal: AbortSignal.timeout(4500),
  }, [
    { address: '2606:4700::1111', family: 6 },
    { address: '8.8.8.8', family: 4 },
  ])).resolves.toBe(302);
  expect(local.attempts.slice(before)).toEqual(['2606:4700::1111', '8.8.8.8']);
  expect(local.requests).toBe(requests + 1);
});

it('does not fall back when an authenticated receiver stalls after the request', async () => {
  const before = local.attempts.length;
  const requests = local.requests;
  const controller = new AbortController();
  local.slowReceived=()=>controller.abort();
  try {
    await expect(deliverToAddresses(defaultTransport, {
      url: new URL('https://example.com/slow'), headers: {}, body: Buffer.from('{}'),
      signal: controller.signal,
    }, [
      { address: '8.8.8.8', family: 4 },
      { address: '1.1.1.1', family: 4 },
    ])).rejects.toThrow();
  } finally { local.slowReceived=undefined; }
  expect(local.attempts.slice(before)).toEqual(['8.8.8.8']);
  expect(local.requests).toBe(requests + 1);
});

it('accepts a successful response as soon as its final status arrives', async () => {
  await expect(send('/headers-only', 'example.com', AbortSignal.timeout(1000))).resolves.toBe(200);
});

it('never signs with a revoked secret after a pending TLS connection authenticates', async () => {
  const f = fixture(undefined, defaultTransport);
  const endpoint = await f.create();
  await f.fanOut();
  let entered!: () => void, resume!: () => void;
  const connecting = new Promise<void>(resolve => { entered = resolve; });
  const paused = new Promise<void>(resolve => { resume = resolve; });
  pauseHandshake = () => { entered(); return paused; };
  try {
    const delivery = f.service.runDelivery(f.delivery());
    await connecting;
    const rotation = await f.service.rotateSecret(f.caller, endpoint.id, { revokePrevious: true });
    resume();
    await delivery;
    const headers = receivedHeaders as Record<string, string>;
    const rawBody = Buffer.from(JSON.stringify(f.event));
    expect(verifyWebhook({ secret: rotation.secret, headers, rawBody, now: f.now() })).toEqual(f.event);
    expect(() => verifyWebhook({ secret: endpoint.secret, headers, rawBody, now: f.now() })).toThrow();
  } finally {
    resume();
    pauseHandshake = undefined;
  }
});

it('rejects an oversized response header', async () => {
  await expect(send('/oversized-headers')).rejects.toMatchObject({ code: 'HPE_HEADER_OVERFLOW' });
});

it('sends no HTTP request after an endpoint is deleted during its TLS handshake', async () => {
  const f = fixture(undefined, defaultTransport);
  const endpoint = await f.create();
  await f.fanOut();
  let entered!: () => void, resume!: () => void;
  const connecting = new Promise<void>(resolve => { entered = resolve; });
  const paused = new Promise<void>(resolve => { resume = resolve; });
  pauseHandshake = () => { entered(); return paused; };
  const before = local.requests;
  try {
    const delivery = f.service.runDelivery(f.delivery());
    await connecting;
    await f.service.deleteEndpoint(f.caller, endpoint.id);
    resume();
    await delivery;
    expect(local.requests).toBe(before);
  } finally {
    resume();
    pauseHandshake = undefined;
  }
});

it('reports a lost encryption key even before trying the receiver', async () => {
  const f = fixture(undefined, defaultTransport);
  await f.create();
  await f.fanOut();
  const restarted = f.makeService();
  const before = local.attempts.length;
  await expect(restarted.runDelivery(f.delivery())).rejects.toMatchObject({ code: 'EWHSEC_CURRENT_UNREADABLE' });
  expect(local.attempts).toHaveLength(before);
  expect(f.warnings[0]?.fields?.reason).toBe('current_secret_unreadable');
});

it('times out a stalled HTTP response even without a caller deadline', async () => {
  await expect(send('/slow')).rejects.toMatchObject({ code: 'ABORT_ERR' });
}, 13000);

it('a cancelled job never sends HTTP bytes after a pending TLS handshake', async () => {
  const f = fixture(undefined, defaultTransport);
  await f.create();
  await f.fanOut();
  let entered!: () => void, resume!: () => void;
  const connecting = new Promise<void>(resolve => { entered = resolve; });
  const paused = new Promise<void>(resolve => { resume = resolve; });
  pauseHandshake = () => { entered(); return paused; };
  const before = local.requests;
  const controller = new AbortController();
  try {
    const delivery = f.service.runDelivery(f.delivery(), controller.signal);
    await connecting;
    controller.abort();
    await expect(delivery).rejects.toMatchObject({ code: 'unavailable' });
    resume();
    expect(local.requests).toBe(before);
  } finally {
    resume();
    pauseHandshake = undefined;
  }
});

it('accepts an answer after six seconds within the original ten-second network budget', async () => {
  await expect(send('/patient', undefined, AbortSignal.timeout(10000))).resolves.toBe(204);
}, 12000);
