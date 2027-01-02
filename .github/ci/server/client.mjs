// The product and the people who sign, for the checks of the server script.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import https from 'node:https';
import { randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { crc32, deflateSync } from 'node:zlib';
import { PDFDocument } from 'pdf-lib';
import { createClient, sha256, signFromLink } from '../../../examples/outside-client/client.mjs';
import { verifyProof } from '../../../examples/outside-client/proof.mjs';

const baseUrl = process.env.BASE_URL;
// The links name the public address. A server behind a proxy that is not there is reached on its own port.
const publicUrl = 'https://signing.example.com';
// Some checks ask more in a minute than the service allows one key.
const plainFetch = globalThis.fetch;
globalThis.fetch = async (...call) => {
  for (let attempt = 0; ; attempt++) {
    const answer = await plainFetch(...call);
    if (answer.status !== 429 || attempt === 20) return answer;
    await delay(5000);
  }
};
const [command, name, more] = process.argv.slice(2);
const file = `${process.env.SPACE}/${name}.json`;
const apiKey = (await readFile(`${process.env.SPACE}/key`, 'utf8')).trim();
const client = createClient({ baseUrl, apiKey, account: 'customer-1' });

const many = { version: '2027-01-02.many.v1', accepted: true, confirmedBy: 'Sender' };

async function until(what, read) {
  for (let attempt = 0; attempt < 120; attempt++) {
    const value = await read();
    if (value) return value;
    await delay(500);
  }
  throw new Error('Waited too long for ' + what);
}
async function invitation(id) {
  const { messages } = await (await fetch('http://127.0.0.1:8025/api/v1/messages?limit=500')).json();
  for (const message of messages) {
    const { Text } = await (await fetch('http://127.0.0.1:8025/api/v1/message/' + message.ID)).json();
    const link = Text?.match(/https:\/\/[^\s<>"']+\/sign\/[^\s<>"']+#t=[A-Za-z0-9_-]+/)?.[0];
    if (link && new URL(link).pathname.endsWith(id)) {
      assert.equal(new URL(link).origin, publicUrl);
      return link.replace(publicUrl, baseUrl);
    }
  }
}
/** A picture with one colour. */
const png = red => picture(120, 40, Buffer.from(Array(40).fill([0, ...Array(120).fill([red, 74, 128]).flat()]).flat()));
function picture(width, height, lines) {
  const part = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]), whole = Buffer.alloc(body.length + 8);
    whole.writeUInt32BE(data.length); body.copy(whole, 4); whole.writeUInt32BE(crc32(body), body.length + 4);
    return whole;
  };
  const size = Buffer.alloc(13); size.writeUInt32BE(width, 0); size.writeUInt32BE(height, 4); size.set([8, 2], 8);
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), part('IHDR', size), part('IDAT', deflateSync(lines)), part('IEND', Buffer.alloc(0))]);
}
async function send(asks, more = {}, large = false) {
  await createClient({ baseUrl, apiKey }).saveAccount('customer-1', 'Customer Ltd');
  const pdf = await PDFDocument.create();
  const page = pdf.addPage();
  page.drawText('Document ' + name);
  if (large) {
    // Noise, which nothing can make smaller.
    const lines = randomBytes(2300 * (1 + 2300 * 3));
    for (let line = 0; line < 2300; line++) lines[line * (1 + 2300 * 3)] = 0;
    page.drawImage(await pdf.embedPng(picture(2300, 2300, lines)), { x: 50, y: 50, width: 400, height: 400 });
  }
  const document = await client.uploadPdf(await pdf.save(), name + '.pdf');
  return client.createRequest({ documentId: document.id, title: 'Document ' + name, senderName: 'Sender',
    signers: [{ key: 'one', name: 'Signer', email: `${name}@example.com` }], senderConfirmation: { version: '2026-12-31.v1', accepted: true, confirmedBy: 'Sender' },
    ...more, ...(asks ? { placement: { mode: 'fields', fields: [{ signer: 'one', type: 'signature', page: 1, x: 50, y: 600, width: 180, height: 50 }],
      inputs: [{ signer: 'one', key: 'plate', label: 'Number plate', kind: 'text', boxes: [{ page: 1, x: 50, y: 400, width: 200, height: 20 }] }] } } : {}) });
}
async function files(id) {
  const request = await client.getRequest(id);
  assert.equal(request.status, 'completed');
  for (const kind of ['original', 'presented', 'sealed', 'certificate', 'proof']) assert.equal(sha256(await client.download(id, kind)), request.hashes[kind], kind);
  const keys = await (await fetch(baseUrl + '/.well-known/esign-proof-keys.json')).json();
  verifyProof(JSON.parse(Buffer.from(await client.download(id, 'proof')).toString('utf8')), keys);
  return { hashes: request.hashes, evidence: await client.evidence(id), keys };
}

switch (command) {
  // One document from the upload to the finished files.
  case 'sign': {
    const { id } = await send();
    const link = await until('the invitation', () => invitation(id));
    await signFromLink(link);
    await until('the finished files', async () => (await client.getRequest(id)).status === 'completed');
    await writeFile(file, JSON.stringify({ id, ...await files(id) }));
    console.log(`signed ${name}`);
    break;
  }
  // The same document, files, proof and evidence as before.
  case 'same': {
    const { id, ...before } = JSON.parse(await readFile(file, 'utf8'));
    assert.deepEqual(await files(id), before);
    console.log(`${name} is exactly as before`);
    break;
  }
  case 'send': {
    const { id } = await send();
    await writeFile(file, JSON.stringify({ id }));
    console.log(`sent ${name}`);
    break;
  }
  // Whoever does not sign gets reminders.
  case 'remind': {
    const { id } = await send(false, { remindEveryDays: 2 });
    await writeFile(file, JSON.stringify({ id }));
    await until('the invitation', () => invitation(id));
    console.log(`sent ${name} with reminders`);
    break;
  }
  // The colour and the logo of the customer. Each colour comes with another picture.
  case 'look': {
    await createClient({ baseUrl, apiKey }).saveAccount('customer-1', 'Customer Ltd');
    await client.saveLook(name);
    await client.saveLogo(png(parseInt(name.slice(1, 3), 16)));
    console.log(`the look is ${name}`);
    break;
  }
  case 'look-is': {
    const look = await client.getLook();
    assert.equal(look.accentColor, name);
    assert.ok(look.logo.width >= 120);
    console.log(`the look is still ${name}`);
    break;
  }
  // A document in which the signer fills something in. It is signed, and may have to wait for the finished files.
  case 'ask': {
    const { id } = await send(true);
    await writeFile(file, JSON.stringify({ id, link: await until('the invitation', () => invitation(id)) }));
    console.log(`asked ${name}`);
    break;
  }
  case 'answer': {
    const { id, link } = JSON.parse(await readFile(file, 'utf8'));
    await signFromLink(link, undefined, { answers: { plate: 'AB12 CDE' } });
    await writeFile(file, JSON.stringify({ id }));
    console.log(`answered ${name}`);
    break;
  }
  case 'finished': {
    const { id } = JSON.parse(await readFile(file, 'utf8'));
    await until('the finished files', async () => (await client.getRequest(id)).status === 'completed');
    assert.deepEqual((await client.getRequest(id)).signers[0].answers, { plate: 'AB12 CDE' });
    await writeFile(file, JSON.stringify({ id, ...await files(id) }));
    console.log(`finished ${name}`);
    break;
  }
  case 'finish': {
    const { id } = JSON.parse(await readFile(file, 'utf8'));
    await signFromLink(await until('the invitation', () => invitation(id)));
    await until('the finished files', async () => (await client.getRequest(id)).status === 'completed');
    await writeFile(file, JSON.stringify({ id, ...await files(id) }));
    console.log(`signed ${name}`);
    break;
  }
  // Signs while the service is held, so the finished files have to wait.
  case 'only-sign': {
    const { id } = JSON.parse(await readFile(file, 'utf8'));
    await signFromLink(await until('the invitation', () => invitation(id)));
    console.log(`signed ${name}, without waiting for the files`);
    break;
  }
  case 'status': {
    const { id } = JSON.parse(await readFile(file, 'utf8'));
    assert.equal(await client.getRequest(id).then(request => request.status, error => error.code), more);
    console.log(`${name}: ${more}`);
    break;
  }
  // Whether the finished PDFs have a digital signature inside, and which certificate the evidence names.
  case 'certificate': {
    const { id } = JSON.parse(await readFile(file, 'utf8'));
    const named = (await client.evidence(id)).find(record => record.type === 'completed').signingCertificate;
    assert.equal(named?.subject.includes('CN=Example Ltd documents') ?? 'none', more === 'none' ? 'none' : true);
    for (const kind of ['sealed', 'certificate']) assert.equal(Buffer.from(await client.download(id, kind)).includes('ETSI.CAdES.detached'), more !== 'none');
    console.log(`${name}: ${more === 'none' ? 'no digital signature' : 'signed with the certificate'}`);
    break;
  }
  // Somebody on the same computer, past the web server, who names another address.
  case 'past-proxy': {
    const { id } = await send();
    const link = await until('the invitation', () => invitation(id));
    const through = globalThis.fetch;
    globalThis.fetch = (url, options) => through(url, { ...options, headers: { ...options?.headers, 'x-forwarded-for': '203.0.113.9', 'proxy-authorization': 'Bearer a guess' } });
    await signFromLink(link.replace(baseUrl, more));
    globalThis.fetch = through;
    await writeFile(file, JSON.stringify({ id }));
    break;
  }
  // A visitor whose connection ends in the middle of a large file.
  case 'cut-download': {
    const { id } = await send(false, {}, true);
    await signFromLink(await until('the invitation', () => invitation(id)));
    await until('the finished files', async () => (await client.getRequest(id)).status === 'completed');
    for (let attempt = 0; attempt < 3; attempt++) await new Promise((resolve, reject) => {
      https.get(`${baseUrl}/v1/signature-requests/${id}/files/sealed`, { agent: false, headers: { authorization: 'Bearer ' + apiKey, 'x-signing-account': 'customer-1' } }, answer => {
        answer.on('error', () => {});
        // At the first piece, because this computer could take all of it into its buffers.
        answer.once('readable', () => { answer.destroy(); resolve(); });
        if (answer.statusCode !== 200) reject(new Error('The download was refused: ' + answer.statusCode));
      }).on('error', reject);
    });
    console.log('cut three downloads off');
    break;
  }
  case 'address': {
    const { id } = JSON.parse(await readFile(file, 'utf8'));
    const signed = (await client.evidence(id)).find(record => record.type === 'signed') ?? assert.fail('no signature in the evidence');
    assert.equal(signed.ip, more);
    console.log(`the evidence names ${more}`);
    break;
  }
  // One template to many people, and straight on while the rows are still going out.
  case 'many': {
    await createClient({ baseUrl, apiKey }).saveAccount('customer-1', 'Customer Ltd');
    const pdf = await PDFDocument.create();
    pdf.addPage().drawText('Lease');
    const document = await client.uploadPdf(await pdf.save(), 'lease.pdf');
    const template = await client.createTemplate({ name: 'Lease', documentId: document.id, title: 'Lease', roles: [{ key: 'one', label: 'Tenant', order: 1 }], placement: { mode: 'signature_page' } });
    const { batch } = await client.createBatch({ template: { id: template.id, version: 1 }, senderName: 'Sender', senderConfirmation: many,
      rows: Array.from({ length: Number(more) }, (_, n) => ({ people: [{ role: 'one', name: `Person ${n}`, email: `person${n}@example.com` }] })) });
    await writeFile(file, JSON.stringify({ id: batch.id }));
    console.log(`sending ${name}`);
    break;
  }
  case 'many-is': {
    const { id } = JSON.parse(await readFile(file, 'utf8')), batch = await client.getBatch(id);
    assert.equal(batch.status, more);
    assert.ok(batch.counts.waiting > 0, 'nothing is left to send, so this shows nothing');
    console.log(`${name}: ${batch.status} ${JSON.stringify(batch.counts)}`);
    break;
  }
  case 'many-on': {
    const { id } = JSON.parse(await readFile(file, 'utf8'));
    await client.continueBatch(id, many, true);
    const ended = async () => { const batch = await client.getBatch(id); return batch.status === 'finished' && batch; };
    const { rows } = await until('the whole table', ended).catch(() => until('the whole table', ended)).catch(() => until('the whole table', ended));
    const made = [];
    for (let cursor = ''; cursor !== null;) { const page = await client.listBatchRows(id, '?limit=100' + cursor); made.push(...page.data.map(row => row.requestId)); cursor = page.nextCursor ? '&cursor=' + encodeURIComponent(page.nextCursor) : null; }
    assert.equal(made.length, rows);
    assert.ok(made.every(Boolean));
    assert.equal(new Set(made).size, rows);
    console.log(`${name} is finished`);
    break;
  }
  default: throw new Error('Unknown command');
}
