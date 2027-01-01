import { expect, test, vi } from 'vitest';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { apiKey, fixture } from './fixture.js';
import { stalledDownload } from './download-socket.js';

test('a client that never reads a large list is disconnected by the server inactivity timeout', async () => {
  const f = await fixture(undefined, undefined, { inactivityMs: 500 });
  const title = 'a'.repeat(20 * 1024 * 1024);
  f.signing.listRequests.mockResolvedValue({ data: [{ title }], nextCursor: null });
  const connection=once(f.server,'connection');
  const socket = stalledDownload(f.baseUrl, '/v1/signature-requests', apiKey);
  try {
    const [peer]=await connection;
    // The server must close the stalled connection before the client reads.
    await once(peer,'close');
    expect(f.signing.listRequests).toHaveBeenCalledTimes(1);
    const received = await new Promise<number>(resolve => {
      let size = 0;
      socket.on('data', chunk => { size += chunk.length; });
      socket.once('close', () => resolve(size));
      socket.resume();
    });
    expect(received).toBeLessThan(title.length);
    expect((await f.call('/healthz')).status).toBe(200);
  } finally {
    socket.destroy();
    await f.close();
  }
});

test('the default timeout allows the upload inspection queue, and a quiet inspection can finish', async () => {
  const f = await fixture(undefined, undefined, {});
  try {
    expect(f.server.timeout).toBe(150_000);
    // Scale the inspection and timeout by the same factor for a fast test.
    f.server.setTimeout(1000);
    f.signing.uploadDocument.mockImplementationOnce(async () => {
      await new Promise(resolve => setTimeout(resolve, 600));
      return { id: 'doc_' + 'a'.repeat(26) };
    });
    const response = await f.call('/v1/documents', {
      method: 'POST', headers: { 'content-type': 'application/pdf', 'idempotency-key': randomUUID() },
      body: 'pdf',
    });
    expect(response.status).toBe(201);
    expect((await response.json()).id).toBe('doc_' + 'a'.repeat(26));
  } finally { await f.close(); }
});
