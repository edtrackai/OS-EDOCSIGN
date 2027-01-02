import { createServer } from 'node:net';
import { expect, it } from 'vitest';
import { checkMail, mailProblem } from '../mail.js';

/** A mail server without encryption, which is only accepted on this computer. */
async function server(password: string) {
  const seen: string[] = [];
  const socket = createServer(connection => {
    connection.write('220 test\r\n');
    let message = false;
    connection.on('data', data => {
      for (const line of data.toString().split('\r\n').filter(Boolean)) {
        seen.push(line);
        if (message) { if (line === '.') { message = false; connection.write('250 accepted\r\n'); } continue; }
        if (/^EHLO/.test(line)) connection.write('250-test\r\n250 AUTH PLAIN\r\n');
        else if (/^AUTH/.test(line)) connection.write(Buffer.from(line.split(' ')[2]!, 'base64').toString() === `\0user\0${password}` ? '235 ok\r\n' : '535 no\r\n');
        else if (/^DATA/.test(line)) { message = true; connection.write('354 go\r\n'); }
        else if (/^QUIT/.test(line)) connection.end('221 bye\r\n');
        else connection.write('250 ok\r\n');
      }
    });
    connection.on('error', () => {});
  });
  await new Promise<void>(resolve => socket.listen(0, '127.0.0.1', resolve));
  return { seen, baseUrl: 'https://signing.example.com', smtp: { host: '127.0.0.1', port: (socket.address() as { port: number }).port, from: 'signing@example.com', user: 'user', pass: password }, close: () => socket.close() };
}

it('signs in with any password, sends the test message, and explains what is wrong without the password', async () => {
  const password = `a$b#c'd"e\\f g`;
  const mail = await server(password);
  try {
    expect(await checkMail(mail)).toBe('The mail server takes the user name and the password.');
    expect(await checkMail({ ...mail, smtp: { ...mail.smtp, user: undefined, pass: undefined } })).toMatch(/^The mail server answers\. No SMTP_USER is set/);
    expect(mail.seen.some(line => line.startsWith('MAIL'))).toBe(false);
    await checkMail(mail, 'operator@example.com');
    expect(mail.seen).toContain('RCPT TO:<operator@example.com>');
    const sent = mail.seen.join('\n').replace(/=\n/g, '');
    expect(sent).toMatch(/only a test\. The signing service on signing\.example\.com sent it on 20\d\d-\d\d-\d\d at \d\d:\d\d \(UTC\)/);
    expect(sent).not.toMatch(/https?:|href/);
    const wrong = await checkMail({ ...mail, smtp: { ...mail.smtp, pass: password + 'x' } }).catch(error => error as Error);
    expect((wrong as Error).message).toMatch(/^The mail server refused the user name or the password\. /);
    await expect(checkMail(mail, 'nobody')).rejects.toThrow('not an email address');
  } finally { mail.close(); }
  const gone = await checkMail(mail).catch(error => error as Error);
  expect((gone as Error).message).toContain('cannot be reached');
  expect((gone as Error).message).not.toContain(password);
  const meant = (error: object) => mailProblem(Object.assign(new Error('secret text'), error), mail.smtp);
  expect(meant({ code: 'EDNS' })).toContain('SMTP_HOST');
  expect(meant({ code: 'ETIMEDOUT' })).toContain('hosting companies block');
  expect(meant({ code: 'EENVELOPE', responseCode: 550 })).toContain('SMTP_FROM');
  expect(mailProblem(Object.assign(new Error('secret text'), { code: 'ESOMETHING' }), mail.smtp)).not.toContain('secret');
});
