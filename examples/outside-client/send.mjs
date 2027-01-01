import { basename } from 'node:path';
import { readFile } from 'node:fs/promises';
import { createClient } from './client.mjs';

const [filename, email] = process.argv.slice(2);
if (!filename || !email || !process.env.API_KEY) {
  console.error('Usage: API_KEY=... node examples/outside-client/send.mjs PDF SIGNER_EMAIL');
  process.exitCode = 1;
} else {
  const client = createClient({ baseUrl: process.env.BASE_URL ?? 'http://localhost:3000', apiKey: process.env.API_KEY });
  const document = await client.uploadPdf(await readFile(filename), basename(filename));
  const request = await client.createRequest({
    documentId: document.id, title: 'Test document', senderName: 'Sender',
    signers: [{ key: 'signer', name: 'Signer', email }],
    senderConfirmation: { version: '2026-12-31.v1', accepted: true, confirmedBy: 'Sender' },
  });
  console.log(request.id);
}
