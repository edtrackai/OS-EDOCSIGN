import { createServer, type Socket } from 'node:net';
import { expect, it } from 'vitest';
import { createMailer, mailDiagnostic, MailDeliveryError } from '../index.js';

/** A mail server that does something wrong at one step. */
async function failing(at: 'recipient' | 'data' | 'end', how: (socket: Socket) => void) {
  const server = createServer(socket => {
    let body = false;
    socket.on('error', () => {});
    socket.write('220 test\r\n');
    socket.on('data', chunk => {
      const text = chunk.toString();
      if (body) { if (!text.endsWith('\r\n.\r\n')) return; body = false; if (at === 'end') how(socket); return; }
      if (text.startsWith('RCPT') && at === 'recipient' || text.startsWith('DATA') && at === 'data') { how(socket); return; }
      if (text.startsWith('DATA')) { body = true; socket.write('354 go on\r\n'); } else socket.write('250 ok\r\n');
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  return { port: (server.address() as { port: number }).port, close: () => server.close() };
}
const message = { messageId: 'one', to: { email: 'ada@example.com', name: 'Ada' }, subject: 'Code', text: 'Code', html: 'Code' };
const sent = (port: number, host = '127.0.0.1') => createMailer({ host, port, from: 'service@example.com', user: undefined, pass: undefined } as never, 800).send(message as never).then(() => { throw new Error('It was sent'); }, (error: unknown) => error);

it('says that an email was not taken only when that is certain', async () => {
  const notTaken = async (port: number, host?: string) => (await sent(port, host) as MailDeliveryError).notTaken;
  // Nobody there, also when the name has two addresses, and no such name.
  expect([await notTaken(1), await notTaken(1, 'localhost'), await notTaken(25, 'nothing.invalid')]).toEqual([true, true, true]);
  const answers: [Parameters<typeof failing>[0], Parameters<typeof failing>[1], boolean][] = [
    ['recipient', socket => socket.write('550 no\r\n'), true], ['data', socket => socket.write('451 later\r\n'), true], ['end', socket => socket.write('554 no\r\n'), true],
    // The server has all of it, and its answer never comes.
    ['end', socket => socket.destroy(), false], ['end', socket => socket.resetAndDestroy(), false], ['end', () => {}, false],
  ];
  for (const [at, how, expected] of answers) {
    const server = await failing(at, how);
    try { expect(await notTaken(server.port), at + how).toBe(expected); } finally { server.close(); }
  }
  // The server says no and ends the connection in the same moment.
  expect(new MailDeliveryError('ECONNECTION', 421).notTaken).toBe(true);
  // It stays the same when it is read a second time.
  expect(mailDiagnostic(new MailDeliveryError(undefined, undefined, true)).notTaken).toBe(true);
  expect(mailDiagnostic(new Error('unknown')).notTaken).toBe(false);
}, 30_000);
