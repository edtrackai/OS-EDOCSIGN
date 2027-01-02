// Starts the small example program of one language and uses it as its page and the signing service do.
//
//   SIGNING_KEY=esk_... HOOKS_TLS=folder node connect/tests/example.mjs node [docker image]
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, rmdirSync } from 'node:fs';
import { connect } from 'node:net';
import { setTimeout as pause } from 'node:timers/promises';
import { PDFDocument } from 'pdf-lib';
import { Signing } from '../node/osedocsign.mjs';
import { receiveHooks, sign, startProgram, until } from './help.mjs';

const [language, image] = process.argv.slice(2);
const run = {
  node: ['node', 'examples/connect/server.mjs'],
  php: ['php', 'examples/connect/server.php'],
  python: ['python', 'examples/connect/server.py'],
}[language];
const { SIGNING_KEY: key, SIGNING_URL: url = 'http://localhost:3000' } = process.env, software = 'http://localhost:4000';
// events.mjs tests the folder and the events more closely, without the service. The folder for the events is missing at first, so the program cannot save one.
const folder = 'dist/signed', signed = `${folder}/${Date.now()}`;
mkdirSync(folder, { recursive: true });
const program = startProgram(image, run, { SIGNING_URL: url, SIGNING_API_KEY: key, PUBLIC_URL: 'https://hooks.example.com', SIGNED_FOLDER: signed, HOME: folder }, folder);
let said = '', answers = [], delivered;
for (const output of [program.stdout, program.stderr]) output.on('data', part => { said += part; });
// The service sends to a public address. Here stands what would be your web server.
receiveHooks(async (path, { host: _host, connection: _connection, ...headers }, body) => {
  const answer = await fetch(software + path, { method: 'POST', headers, body }), { status } = answer;
  answers.push(status);
  delivered = { path, headers, body, answer: await answer.text() };
  return status;
});
try {
  const paths = ['/signing-link', '/signing-open', '/records/flat-4/lease', '/records/flat-4/report'];
  const address = await until('the address', () => said.match(/Open (http:\/\/localhost:4000\/\?key=[\w-]{30,})/)?.[1]);
  await until('the example', () => fetch(software).then(answer => answer.status, () => false));
  // Somebody who only knows PUBLIC_URL gets nothing, whatever a tunnel makes of the request.
  for (const headers of [{}, { cookie: 'example_key=' }, { cookie: 'example_key' }, { cookie: 'example_key=wrong', 'x-forwarded-for': '127.0.0.1' }]) {
    for (const path of paths) assert.equal((await fetch(software + path, { method: 'POST', headers })).status, 401, path);
    for (const path of ['/', '/?key=', '/?key=wrong']) {
      const answer = await fetch(software + path, { headers, redirect: 'manual' });
      assert.ok([401, 404].includes(answer.status), path + ' answers ' + answer.status);
      assert.equal(answer.headers.get('set-cookie'), null);
    }
  }
  const welcome = await fetch(address, { redirect: 'manual' });
  assert.deepEqual([welcome.status, welcome.headers.get('location')], [303, '/']);
  const cookie = welcome.headers.get('set-cookie').split(';')[0];
  const page = await fetch(software, { headers: { cookie } });
  assert.match(await page.text(), /page\.js/);
  assert.match(page.headers.get('content-security-policy'), /frame-src http:\/\/localhost:3000 blob:; frame-ancestors 'none'/);
  assert.equal((await fetch(software + '/osedocsign-frame.js')).status, 200);
  for (const own of ['mjs', 'php', 'py']) assert.equal((await fetch(`${software}/server.${own}`)).status, 404);

  const press = (path, headers = {}) => fetch(software + path, { method: 'POST', headers: { cookie, ...headers } });
  for (const path of paths.filter(each => each !== '/signing-open')) {
    const answer = await press(path);
    assert.equal(answer.status, 200, path + '\n' + said);
    assert.equal(answer.headers.get('cache-control'), 'no-store');
    assert.match((await answer.json()).url, /^http:\/\/localhost:3000\/office#c=/, path);
  }
  // The browser opens the screens with a link. From then on the page asks every few minutes whether they may stay open.
  const code = new URLSearchParams(new URL((await (await press('/signing-link')).json()).url).hash.slice(1)).get('c');
  const opened = await fetch(url + '/office/session', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) });
  assert.ok(opened.ok, 'the link opens nothing: ' + opened.status);
  const open = await press('/signing-open');
  assert.deepEqual([open.status, await open.json()], [200, { confirmed: 1 }], said);
  assert.equal((await press('/signing-link', { 'sec-fetch-site': 'cross-site' })).status, 403);

  // Somebody signs: the program hears it from the service and fetches the signed PDF.
  const customer = { id: 'customer-1', name: 'Example Ltd' }, signing = new Signing({ url, key });
  const pdf = await PDFDocument.create();
  pdf.addPage().drawText('Lease');
  const { id: documentId } = await signing.uploadDocument(await pdf.save(), customer);
  const request = await signing.createAndSend({ documentId, title: 'Lease', senderName: 'Example Ltd', metadata: { record: 'flat-4' },
    senderConfirmation: { version: '2026-12-31.v1', accepted: true, confirmedBy: 'Example User' } }, [{ key: 'tenant', name: 'Terry Tenant', email: 'terry@example.com' }], customer, 'example');
  await sign(request.id, 'terry@example.com');
  await until('the first attempt', () => answers.length);
  assert.deepEqual(answers, [500], said);
  assert.ok(!delivered.answer.includes(folder), 'the answer shows what went wrong: ' + delivered.answer);
  // The service sends the event again after half a minute. Now it can be saved, and the PDF cannot be written yet.
  const pdfFile = `${signed}/${request.id}.pdf`;
  mkdirSync(pdfFile, { recursive: true });
  await until('the event again', () => answers.length > 1);
  assert.deepEqual(answers, [500, 204], said);
  await pause(11_000);
  assert.ok(!said.includes('Signed: '), said);
  rmdirSync(pdfFile);
  await until('the signed PDF', () => said.includes('Signed: '));
  assert.match(readFileSync(pdfFile, 'latin1'), /^%PDF/);
  // The same event once more changes nothing.
  const { path: hook, headers, body } = delivered;
  assert.equal((await fetch(software + hook, { method: 'POST', headers, body })).status, 204);
  await pause(11_000);
  assert.equal(said.match(/Signed: flat-4, \d{3,} bytes/g)?.length, 1, said);
  // A stranger sends too much, or says a wrong length.
  // With so much left to send, the answer can get lost with the connection. Later calls show that the program goes on.
  const tooMuch = await fetch(software + hook, { method: 'POST', body: new Uint8Array(3_000_000) }).then(each => each.status, () => 'cut');
  assert.ok([413, 'cut'].includes(tooMuch), tooMuch);
  const wrongLength = await new Promise((resolve, reject) => {
    const socket = connect(4000, 'localhost', () => socket.write('POST /signing-webhook/customer-1 HTTP/1.1\r\nHost: localhost\r\nContent-Length: -1\r\n\r\n'));
    let got = '';
    socket.on('data', part => { got += part; }).on('error', () => {}).on('close', () => resolve(got.split('\r\n')[0]));
    setTimeout(() => reject(new Error('still waiting for what never comes')), 5000).unref();
  });
  assert.ok(!/ 2\d\d /.test(wrongLength), wrongLength);
  if (language === 'node') {
    // An error of your own software can have any code.
    const { exampleSoftware } = await import('../../examples/connect/server.mjs');
    const other = exampleSoftware({ signingUrl: url, apiKey: key, signedInUser() { throw Object.assign(new Error('The database is down'), { code: 11000 }); } }).listen(0, 'localhost');
    await until('the other program', () => other.address());
    assert.equal((await fetch(`http://localhost:${other.address().port}/signing-link`, { method: 'POST' })).status, 500);
    other.close();
  }
  const forged = { 'webhook-id': 'dlv_1', 'webhook-timestamp': String(Math.floor(Date.now() / 1000)), 'webhook-signature': 'v1,' + 'A'.repeat(43) + '=' };
  for (const path of ['/signing-webhook/customer-1', '/signing-webhook/nobody'])
    assert.equal((await fetch(software + path, { method: 'POST', headers: forged, body: '{"type":"request.completed"}' })).status, 400, path);
  assert.ok(!said.includes(key.slice(0, 12)), 'the key is printed');
  console.log('ok     the example program');
} catch (error) {
  console.error(error, '\nThe program said:\n' + said);
  process.exitCode = 1;
}
program.kill();
setTimeout(() => process.exit(), 1000);
