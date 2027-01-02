import { createServer, type Socket } from 'node:net';
import { expect, test } from 'vitest';
import { integration, until } from '../../__tests__/integration-fixture.js';
import { createMailer, mailOptions } from '../../mail/index.js';
import { startService } from '../../index.js';
import { signFromLink } from '../../../examples/outside-client/client.mjs';
import { databaseUrl } from '../../store/__tests__/database.js';
import { drawPng } from '../../pdf/png-fixtures.js';
import { LOGO_CID } from '../../contract/index.js';

const picture = drawPng(300, 100, x => [x % 256, 30, 90, 255]);

test.skipIf(!databaseUrl)('an email without a look has no logo, no button and no attachment', async () => {
  const f = await integration();
  try {
    const service = await f.start(), { client } = await f.account(service);
    await f.request(client, 'plain@example.com');
    const link = await until(() => f.mailbox('plain@example.com')), mail = f.mail[0]!;
    const words = mail.text.slice(0, -link.length - 1);
    expect(Object.keys(mail)).toEqual(['messageId', 'to', 'subject', 'text', 'html']);
    expect(mail.html).toBe(`<p style="overflow-wrap:anywhere;word-break:break-word">${words.replaceAll('\n', '<br>')}</p><p><a href="${link}">Open the document to sign</a></p><p style="word-break:break-all;overflow-wrap:anywhere">${link}</p>`);
    expect(Object.keys(mailOptions('sender@example.com', mail))).toEqual(['from', 'to', 'subject', 'text', 'html', 'messageId', 'disableFileAccess', 'disableUrlAccess']);
  } finally { await f.close(); }
}, 30_000);

test.skipIf(!databaseUrl)('every email has the logo with the name next to it and a button in the colour, and the text has all of it too', async () => {
  const f = await integration();
  try {
    const service = await f.start(), { client } = await f.account(service);
    await client.saveLogo(picture); await client.saveLook('#FFD400');
    const request = await f.request(client, 'ada@example.com'), link = await until(() => f.mailbox('ada@example.com'));
    await signFromLink(link);
    const done = await until(() => f.mail.find(mail => mail.text.includes('/files/')));
    for (const mail of [f.mail[0]!, done]) {
      expect(mail.html).toContain(`<img src="cid:${LOGO_CID}" alt="" width="132" height="44" style="display:block"></td><td style="padding-left:12px">${request.senderName}</td>`);
      expect(mail.html).toMatch(/background:#ffd400;border:1px solid #[0-9a-f]{6};border-radius:5px"><a href="http:\S+" style="[^"]*color:#000000/);
      expect(mail.html).not.toMatch(/src="(?!cid:)/);
      expect(Buffer.from(mail.logo!).subarray(1, 4).toString()).toBe('PNG');
      expect(mail.text).toMatch(/http:\S+#t=/);
    }
    // Only a colour: no logo and no table for it.
    await client.deleteLogo(); await client.saveLook('#174a80');
    await f.request(client, 'colour@example.com');
    await until(() => f.mailbox('colour@example.com'));
    const mail = f.mail.find(each => each.to.email === 'colour@example.com')!;
    expect(mail).not.toHaveProperty('logo');
    expect([mail.html.startsWith('<p '), mail.html.includes('<img'), mail.html.includes('#174a80')]).toEqual([true, false, true]);
  } finally { await f.close(); }
}, 40_000);

test.skipIf(!databaseUrl)('a mail server that refuses the picture gets the email once more without it, and every other refusal is as before', async () => {
  const f = await integration(), sockets = new Set<Socket>(), received: { to: string; body: string; answer: string }[] = [];
  const server = createServer(socket => {
    sockets.add(socket); socket.on('close', () => sockets.delete(socket)); socket.on('error', () => {});
    let buffer = '', body: string | null = null, to = '';
    socket.write('220 local\r\n');
    socket.on('data', chunk => {
      buffer += chunk.toString('latin1');
      for (let end; (end = buffer.indexOf('\r\n')) >= 0;) {
        const line = buffer.slice(0, end); buffer = buffer.slice(end + 2);
        if (body !== null) {
          if (line !== '.') { body += line + '\n'; continue; }
          const answer = body.includes('image/png') && to.includes('no-pictures') ? '554 Content refused' : to.includes('later') ? '451 Later' : '250 OK';
          received.push({ to, body, answer }); body = null; socket.write(answer + '\r\n');
        } else if (/^RCPT TO/i.test(line)) { to = line; if (to.includes('unknown')) { received.push({ to, body: '', answer: '550' }); socket.write('550 Unknown\r\n'); } else socket.write('250 OK\r\n'); }
        else if (/^DATA/i.test(line)) { body = ''; socket.write('354 Go\r\n'); }
        else if (/^QUIT/i.test(line)) socket.end('221 Bye\r\n');
        else socket.write('250 OK\r\n');
      }
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const service = await startService(f.config, { mailer: createMailer({ host: '127.0.0.1', port: (server.address() as { port: number }).port, from: 'sender@example.com', user: undefined, pass: undefined }), logger: { info() {}, warn() {}, error() {} } });
  try {
    const { client } = await f.account(service);
    await client.saveLogo(picture);
    const attempts = async (name: string, number: number) => { await f.request(client, name + '@example.com'); return until(() => { const mine = received.filter(each => each.to.includes(name)); return mine.length >= number ? mine : undefined; }); };
    const [good] = await attempts('ada', 1);
    // One letter with its text, and beside that the picture inside it.
    expect(good!.body).toMatch(/multipart\/alternative[^]*text\/plain[^]*multipart\/related[^]*text\/html[^]*image\/png/);
    expect(good!.body).toMatch(/Content-Id: <logo@sender>/i);
    expect(good!.body).toMatch(/Content-Disposition: inline/i);
    const both = await attempts('no-pictures', 2);
    expect(both.map(each => [each.answer, each.body.includes('image/png'), each.body.includes('cid:')])).toEqual([['554 Content refused', true, true], ['250 OK', false, false]]);
    const id = (body: string) => body.match(/Message-ID:\s*(\S+)/i)![1];
    expect(id(both[0]!.body)).toBe(id(both[1]!.body));
    await attempts('later', 1); await attempts('unknown', 1);
    await attempts('ben', 1);
    expect(received.filter(each => each.to.includes('later'))).toHaveLength(1);
    expect(received.filter(each => each.to.includes('unknown'))).toHaveLength(1);
  } finally { await service.close(); for (const socket of sockets) socket.destroy(); server.close(); await f.close(); }
}, 40_000);
