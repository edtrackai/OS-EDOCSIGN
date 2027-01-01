import { createServer, type Socket } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { expect, it } from 'vitest';
import { databaseUrl } from '../../store/__tests__/database.js';
import { makeJob, processFixture } from './process-fixture.js';

it.skipIf(!databaseUrl)('SIGTERM drains an SMTP send and consumes exactly one successful try', async () => {
  const f = await processFixture();
  const sockets = new Set<Socket>();
  let received = 0;
  let accept!: () => void;
  let receivedMessage!: () => void;
  const message = new Promise<void>(resolve => { receivedMessage = resolve; });
  const server = createServer(socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.setEncoding('utf8');
    socket.write('220 local test SMTP\r\n');
    let buffer = '', data = false;
    socket.on('data', chunk => {
      buffer += chunk;
      while (buffer.includes('\r\n')) {
        const end = buffer.indexOf('\r\n');
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (data) {
          if (line === '.') {
            data = false;
            received++;
            accept = () => { if (!socket.destroyed) socket.write('250 Accepted\r\n'); };
            receivedMessage();
          }
        } else if (/^EHLO|^HELO/i.test(line)) socket.write('250 local\r\n');
        else if (/^DATA/i.test(line)) { data = true; socket.write('354 End with dot\r\n'); }
        else if (/^QUIT/i.test(line)) socket.end('221 Bye\r\n');
        else socket.write('250 OK\r\n');
      }
    });
  });
  try {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing SMTP port');
    const worker = await f.worker(2, undefined, 1000, address.port);
    await f.enqueue(makeJob('invite_signer', 'req_' + 'a'.repeat(26)));
    worker.tick('invite_signer', 'smtp');
    await message;
    expect((await f.rows())[0]).toMatchObject({ attempt: 1, tries: 1, failed: false });
    const stopped = worker.terminate();
    await worker.receive('stopping');
    await delay(100);
    accept();
    expect(await stopped).toEqual({ code: 0, signal: null });
    expect(await f.rows()).toHaveLength(0);
    expect(await f.effects('success')).toBe(1);
    const successor = await f.worker(2, undefined, 1000, address.port);
    successor.tick('invite_signer', 'smtp');
    expect(await successor.receive('done')).toMatchObject({ claimed: false });
    expect(received).toBe(1);
  } finally {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await f.close();
  }
}, 15_000);

it.skipIf(!databaseUrl)('SIGTERM releases a hung last-try finalisation without a failure follow-up', async () => {
  const f = await processFixture();
  try {
    const worker = await f.worker(2, undefined, 200);
    await f.enqueue(makeJob('finalise_request', 'req_' + 'a'.repeat(26)));
    await f.admin.query('UPDATE esign.jobs SET attempt=7,tries=7');
    worker.tick('finalise_request', 'never');
    await worker.receive('entered');
    const started = performance.now();
    const stopped = worker.terminate();
    await worker.receive('stopping');
    expect(await stopped).toEqual({ code: 0, signal: null });
    expect(performance.now() - started).toBeGreaterThanOrEqual(190);
    const [row] = await f.rows();
    expect(row).toMatchObject({ attempt: 8, tries: 7, failed: false, lease: null, error: null });
    expect(row.due.getTime()).toBeLessThanOrEqual(Date.now());
    expect(await f.effects('failure')).toBe(0);
    expect(worker.messages).not.toContainEqual(expect.objectContaining({ type: 'log', message: 'job_failed' }));
    const successor = await f.worker(2, undefined, 200);
    successor.tick('finalise_request');
    await successor.receive('done');
    expect(await f.rows()).toHaveLength(0);
  } finally { await f.close(); }
}, 10_000);

it.skipIf(!databaseUrl)('twenty SIGTERM restarts of a slow job do not consume its tries', async () => {
  const f = await processFixture();
  try {
    await f.enqueue(makeJob('invite_signer', 'req_' + 'a'.repeat(26)));
    for (let attempt = 1; attempt <= 20; attempt++) {
      const worker = await f.worker(2, undefined, 60);
      worker.tick('invite_signer', 'slow');
      await worker.receive('entered');
      expect(await worker.terminate()).toEqual({ code: 0, signal: null });
      expect((await f.rows())[0]).toMatchObject({ attempt, tries: 0, failed: false, lease: null, error: null });
    }
    const successor = await f.worker(2, undefined, 60);
    successor.tick('invite_signer');
    await successor.receive('done');
    expect(await f.rows()).toHaveLength(0);
    expect(await f.effects('success')).toBe(1);
  } finally { await f.close(); }
}, 30_000);

it.skipIf(!databaseUrl)('SIGTERM refuses new work while a running job drains', async () => {
  const f = await processFixture();
  try {
    const worker = await f.worker(2, undefined, 1000);
    await f.enqueue(makeJob('invite_signer', 'req_' + 'a'.repeat(26)));
    worker.tick('invite_signer', 'before');
    await worker.receive('entered');
    const stopped = worker.terminate();
    await worker.receive('stopping');
    await f.enqueue(makeJob('invite_signer', 'req_' + 'b'.repeat(26)));
    worker.tick('invite_signer');
    expect(await worker.receive('done')).toMatchObject({ claimed: false });
    worker.resume();
    expect(await stopped).toEqual({ code: 0, signal: null });
    const [waiting] = await f.rows();
    expect(waiting).toMatchObject({ attempt: 0, tries: 0, failed: false, lease: null });
    expect(await f.effects('success')).toBe(1);
  } finally { await f.close(); }
}, 10_000);
