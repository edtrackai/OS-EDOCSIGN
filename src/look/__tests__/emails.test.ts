import { createServer, type Socket } from 'node:net';
import pg from 'pg';
import { expect, test } from 'vitest';
import { integration, until } from '../../__tests__/integration-fixture.js';
import { madeLanguages } from '../../languages/__tests__/made.js';
import { createMailer, logoCid, mailOptions } from '../../mail/index.js';
import { startService } from '../../index.js';
import { signFromLink } from '../../../examples/outside-client/client.mjs';
import { SENDER_CONFIRMATION } from '../../contract/index.js';
import { databaseUrl } from '../../store/__tests__/database.js';
import { drawPng } from '../../pdf/png-fixtures.js';

const picture = drawPng(300, 100, x => [x % 256, 30, 90, 255]);

test.skipIf(!databaseUrl)('an email without a look has no logo, no button and no attachment', async () => {
  const f = await integration();
  try {
    const service = await f.start(), { client } = await f.account(service);
    await f.request(client, 'plain@example.com');
    const link = await until(() => f.mailbox('plain@example.com')), mail = f.mail[0]!;
    const words = mail.text.slice(0, -link.length - 2);
    expect(Object.keys(mail)).toEqual(['messageId', 'to', 'subject', 'text', 'html']);
    expect(mail.html).toBe(`<p style="margin:0 0 1em;font-size:13px">Sent through a signing service. It has not checked the name of the sender.</p>${words.split('\n\n').slice(1).map(part => `<p style="overflow-wrap:anywhere;word-break:break-word">${part}</p>`).join('')}<p><a href="${link}">Open the document to sign</a></p><p style="word-break:break-all;overflow-wrap:anywhere">${link}</p>`);
    expect(Object.keys(mailOptions('sender@example.com', mail))).toEqual(['from', 'to', 'subject', 'text', 'html', 'messageId', 'disableFileAccess', 'disableUrlAccess']);
  } finally { await f.close(); }
}, 30_000);

test.skipIf(!databaseUrl)('the words on a link cannot bring code into an email, with a colour and without', async () => {
  const bad = '</a><img src=x onerror="alert(1)">&', safe = '&lt;/a&gt;&lt;img src=x onerror=&quot;alert(1)&quot;&gt;&amp;', polish = madeLanguages('pl').get('pl')!;
  const say: typeof polish.say = (name, values) => name === 'email.open' ? bad : polish.say(name, values);
  const f = await integration({}, new Map([['pl', { ...polish, say }]]));
  try {
    const service = await f.start(), { client } = await f.account(service);
    await client.saveAccountLanguage('pl');
    for (const colour of [null, '#FFD400']) {
      if (colour) await client.saveLook(colour);
      const email = (colour ? 'colour' : 'plain') + '@example.com';
      await f.request(client, email); await until(() => f.mailbox(email));
      const { html } = f.mail.find(({ to }) => to.email === email)!;
      expect([html!.includes('background:#ffd400'), html!.includes('>' + safe + '</a>'), html!.includes('<img')]).toEqual([Boolean(colour), true, false]);
    }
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
      expect(mail.html).toContain(`<img src="cid:${logoCid(mail.messageId)}" alt="" width="132" height="44" style="display:block"></td><td style="padding-left:12px">${request.senderName}</td>`);
      expect(mail.html).toMatch(/background:#ffd400;border:1px solid #[0-9a-f]{6};border-radius:5px"><a href="http:\S+" style="[^"]*color:#000000/);
      expect(mail.html).not.toMatch(/src="(?!cid:)/);
      expect(Buffer.from(mail.logo!).subarray(1, 4).toString()).toBe('PNG');
      expect(mail.text).toMatch(/http:\S+#t=/);
    }
    // The name can have any letters, and the picture in every email has its own id.
    await client.createRequest({
      documentId: request.documentId, title: 'Test', senderName: '<b>A & B</b>', signers: [{ key: 'one', name: 'Signer', email: 'letters@example.com', order: 1 }],
      senderConfirmation: { version: SENDER_CONFIRMATION.version, accepted: true, confirmedBy: 'Sender' },
    });
    await until(() => f.mailbox('letters@example.com'));
    const letters = f.mail.find(each => each.to.email === 'letters@example.com')!;
    expect(letters.html).toContain('<td style="padding-left:12px">&lt;b&gt;A &amp; B&lt;/b&gt;</td>');
    expect(new Set([f.mail[0]!, done, letters].map(each => each.html.match(/cid:(\S+)"/)![1])).size).toBe(3);
    // Only a colour: no logo and no table for it.
    await client.deleteLogo(); await client.saveLook('#174a80');
    await f.request(client, 'colour@example.com');
    await until(() => f.mailbox('colour@example.com'));
    const mail = f.mail.find(each => each.to.email === 'colour@example.com')!;
    expect(mail).not.toHaveProperty('logo');
    expect([mail.html.startsWith('<p '), mail.html.includes('<img'), mail.html.includes('#174a80')]).toEqual([true, false, true]);
  } finally { await f.close(); }
}, 40_000);

test.skipIf(!databaseUrl)('the second try goes without the logo, whatever the mail server did with the first', async () => {
  const f = await integration(), sockets = new Set<Socket>(), received: { to: string; picture: boolean }[] = [], links = new Map<string, string>();
  // For every email with a picture: a "later", a "no room" or no answer at all.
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
          const picture = body.includes('image/png'), link = body.replaceAll('=\n', '').replaceAll('=3D', '=').match(/http:\S+\/sign\/\S+#t=[\w-]+/)?.[0];
          if (link) links.set(to, link);
          received.push({ to, picture }); body = null;
          if (picture && to.includes('dropped')) { socket.destroy(); return; }
          socket.write(!picture ? '250 OK\r\n' : to.includes('full') ? '452 No room\r\n' : '451 Later\r\n');
        } else if (/^DATA/i.test(line)) { body = ''; socket.write('354 Go\r\n'); }
        else if (/^QUIT/i.test(line)) socket.end('221 Bye\r\n');
        else { if (/^RCPT TO/i.test(line)) to = line.match(/<(.*?)@/)![1]!; socket.write('250 OK\r\n'); }
      }
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const service = await startService(f.config, { mailer: createMailer({ host: '127.0.0.1', port: (server.address() as { port: number }).port, from: 'sender@example.com', user: undefined, pass: undefined }), logger: { info() {}, warn() {}, error() {} } });
  const database = new pg.Client({ connectionString: f.db.adminUrl });
  try {
    await database.connect();
    const { client } = await f.account(service);
    await client.saveLogo(picture);
    for (const name of ['later', 'full', 'dropped']) {
      const request = await f.request(client, name + '@example.com'), mine = () => received.filter(each => each.to === name);
      await until(async () => {
        // Do not wait for the pause between two tries.
        await database.query("UPDATE esign.jobs SET due=now() WHERE due>now() AND data->>'requestId'=$1", [request.id]);
        return mine().length > 1 || undefined;
      });
      expect(mine(), name).toEqual([{ to: name, picture: true }, { to: name, picture: false }]);
      await until(async () => (await client.evidence(request.id)).some(event => event.type === 'invited') || undefined);
      if (name !== 'later') continue;
      // The email with the finished files is no different.
      await signFromLink(links.get(name)!);
      await until(async () => {
        await database.query("UPDATE esign.jobs SET due=now() WHERE due>now() AND data->>'requestId'=$1", [request.id]);
        return mine().length > 3 || undefined;
      });
      expect(mine().slice(2)).toEqual([{ to: name, picture: true }, { to: name, picture: false }]);
    }
  } finally {
    await database.end();
    await service.close(); for (const socket of sockets) socket.destroy(); server.close(); await f.close(); }
}, 60_000);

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
    // Long lines are broken on the way, in any place.
    expect(good!.body.replaceAll('=\r\n', '').replaceAll('=\n', '')).toContain('cid:' + good!.body.match(/Content-Id: <([0-9a-f]{32}@logo)>/i)![1]);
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
