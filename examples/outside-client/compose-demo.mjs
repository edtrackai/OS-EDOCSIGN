import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdir, writeFile } from 'node:fs/promises';
import { PDFDocument } from 'pdf-lib';
import { createClient, signFromLink, sha256 } from './client.mjs';
import { verifyProof } from './proof.mjs';

const baseUrl = process.env.BASE_URL ?? 'http://localhost:3000';
const mailUrl = process.env.MAIL_URL ?? 'http://localhost:8025';
if (!process.env.API_KEY) throw new Error('API_KEY is required');
const client = createClient({ baseUrl, apiKey: process.env.API_KEY });
const pdf = await PDFDocument.create();
pdf.addPage().drawText('Test document');
const original = await pdf.save();
const document = await client.uploadPdf(original, 'test.pdf');
const request = await client.createRequest({
  documentId: document.id, title: 'Test document', senderName: 'Sender',
  signers: [
    { key: 'first', name: 'First signer', email: 'first@example.com', order: 1 },
    { key: 'second', name: 'Second signer', email: 'second@example.com', order: 2 },
  ],
  senderConfirmation: { version: '2026-12-31.v1', accepted: true, confirmedBy: 'Sender' },
});

/** @template T @param {() => Promise<T | undefined>} read @returns {Promise<T>} */
async function until(read) {
  for (let i = 0; i < 90; i++) {
    const value = await read();
    if (value) return value;
    await delay(1000);
  }
  throw new Error('Timed out waiting for the local service');
}

/** @param {string} email @returns {Promise<string | undefined>} */
async function invitation(email) {
  const response = await fetch(new URL('/api/v1/messages',mailUrl)).catch(() => null);
  if (!response?.ok) return;
  const { messages } = await response.json();
  for (const message of messages ?? []) {
    if (!message.To?.some((/** @type {{Address: string}} */ recipient) => recipient.Address === email)) continue;
    const detail = await fetch(new URL('/api/v1/message/'+message.ID,mailUrl));
    if (!detail.ok) continue;
    const { Text } = await detail.json();
    const match = Text?.match(/https?:\/\/[^\s<>"']+\/sign\/[^\s<>"']+#t=[A-Za-z0-9_-]+/);
    if (match && new URL(match[0]).origin===new URL(baseUrl).origin && new URL(match[0]).pathname==='/sign/'+request.id) return match[0];
  }
}
const first = await until(() => invitation('first@example.com'));
assert.equal(await invitation('second@example.com'), undefined);
await signFromLink(first);
await signFromLink(await until(() => invitation('second@example.com')));
const completed = await until(async () => {
  const value = await client.getRequest(request.id);
  return value.status === 'completed' ? value : undefined;
});
assert.equal(completed.hashes.original, sha256(original));
await mkdir('dist/demo', { recursive: true });
const pdfFiles = /** @type {const} */ (['original', 'presented', 'sealed', 'certificate']);
for (const file of pdfFiles) {
  const bytes = await client.download(request.id, file);
  assert.equal(sha256(bytes), completed.hashes[file]);
  await writeFile(`dist/demo/${file}.pdf`, bytes);
}
const proofBytes=await client.download(request.id,'proof');
assert.equal(sha256(proofBytes),completed.hashes.proof);
const keysResponse=await fetch(new URL('/.well-known/esign-proof-keys.json',baseUrl));
assert.ok(keysResponse.ok);
const keys=await keysResponse.json();
const proof=JSON.parse(Buffer.from(proofBytes).toString('utf8'));
const {record:payload,status:proofStatus}=verifyProof(proof,keys);
assert.equal(proofStatus,'verified');
assert.equal(payload.requestId,completed.id);
assert.equal(payload.completedAt,completed.completedAt);
for(const file of pdfFiles)assert.equal(payload[`${file}Sha256`],completed.hashes[file]);
await writeFile('dist/demo/proof.json',proofBytes);
await writeFile('dist/demo/keys.json',JSON.stringify(keys,null,2));
await writeFile('dist/demo/request.json', JSON.stringify(completed, null, 2));
await writeFile('dist/demo/evidence.json', JSON.stringify(await client.evidence(request.id), null, 2));
console.log('Signed two ordered test invitations and verified four PDFs and the detached proof. Request ID: ' + completed.id);
