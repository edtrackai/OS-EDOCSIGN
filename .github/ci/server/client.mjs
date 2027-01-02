// The product and the people who sign, for the checks of the server script.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { PDFDocument } from 'pdf-lib';
import { createClient, sha256, signFromLink } from '../../../examples/outside-client/client.mjs';
import { verifyProof } from '../../../examples/outside-client/proof.mjs';

const baseUrl = process.env.BASE_URL;
// The links name the public address. A server behind a proxy that is not there is reached on its own port.
const publicUrl = 'https://signing.example.com';
const [command, name, more] = process.argv.slice(2);
const file = `${process.env.SPACE}/${name}.json`;
const apiKey = (await readFile(`${process.env.SPACE}/key`, 'utf8')).trim();
const client = createClient({ baseUrl, apiKey, account: 'customer-1' });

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
async function send() {
  await createClient({ baseUrl, apiKey }).saveAccount('customer-1', 'Customer Ltd');
  const pdf = await PDFDocument.create();
  pdf.addPage().drawText('Document ' + name);
  const document = await client.uploadPdf(await pdf.save(), name + '.pdf');
  return client.createRequest({ documentId: document.id, title: 'Document ' + name, senderName: 'Sender',
    signers: [{ key: 'one', name: 'Signer', email: `${name}@example.com` }], senderConfirmation: { version: '2026-12-31.v1', accepted: true, confirmedBy: 'Sender' } });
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
  case 'finish': {
    const { id } = JSON.parse(await readFile(file, 'utf8'));
    await signFromLink(await until('the invitation', () => invitation(id)));
    await until('the finished files', async () => (await client.getRequest(id)).status === 'completed');
    await writeFile(file, JSON.stringify({ id, ...await files(id) }));
    console.log(`signed ${name}`);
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
  case 'address': {
    const { id } = JSON.parse(await readFile(file, 'utf8'));
    const signed = (await client.evidence(id)).find(record => record.type === 'signed') ?? assert.fail('no signature in the evidence');
    assert.equal(signed.ip, more);
    console.log(`the evidence names ${more}`);
    break;
  }
  default: throw new Error('Unknown command');
}
