import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { PDFDocument, degrees } from 'pdf-lib';
import { SENDER_CONFIRMATION, type Placement, type SealInput } from '../contract/index.js';
import { engine, instant } from './fixtures.js';

// Taken from the code before it could sign PDFs. Without a signing certificate nothing may change.
const before = {
  signature_page: { sealed: 'd7e19047237c58f06dd8a5bf7a0b5176a23023995dd46d35b36bbb02573a49fe', certificate: '42561a0064a0d1b0d51614c4e25f14b7acd07d5135efff23e16e3622ba113ac7' },
  fields: { sealed: '6ead57559d9bb41fe96a09f71dbe8a15dc3ebdc5189167121672d943d846a0b1', certificate: 'fb6428d0a48b46c8b75ff912c3abc5c6527dd62929fe7cfb12be4c27d4d77f5d' },
} as const;
const boxes: Placement = { mode: 'fields', fields: [
  { id: 'a', signerId: 'one', type: 'signature', page: 1, x: 40, y: 60, width: 160, height: 50 },
  { id: 'b', signerId: 'one', type: 'name', page: 2, x: 40, y: 60, width: 160, height: 20 },
  { id: 'c', signerId: 'one', type: 'date', page: 2, x: 40, y: 90, width: 160, height: 20 },
] };

it.each(['signature_page', 'fields'] as const)('gives the same bytes as before when no signing certificate is set (%s)', async mode => {
  const pdf = await PDFDocument.create({ updateMetadata: false });
  pdf.addPage([400, 500]).drawText('Example agreement');
  pdf.addPage([400, 500]).setRotation(degrees(90));
  const { sha256, presented, presentedSha256 } = await engine.inspect(await pdf.save());
  const input: SealInput = {
    requestId: 'request', title: 'Example document', senderName: 'Sender', account: { id: 'account', name: 'Example account' }, confirmedBy: 'Confirming person',
    presented, presentedSha256, originalSha256: sha256, allSignedAt: instant, placement: mode === 'fields' ? boxes : { mode },
    evidence: [{ id: 'created', type: 'created', occurredAt: instant, documentSha256: presentedSha256, signerId: null, apiKeyId: null, ip: null, userAgent: null, signature: null, files: null, reason: null,
      statement: { version: SENDER_CONFIRMATION.version, text: 'Example statement', agreedBy: 'Confirming person' } }],
    signers: [{ signerId: 'one', name: 'Épreuve', email: 'one@example.com', signedAt: instant, ip: '192.0.2.1', signature: { method: 'typed', typedName: 'Épreuve' } }],
  };
  const files = await engine.seal(input);
  const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
  expect({ sealed: hash(files.sealed), certificate: hash(files.certificate) }).toEqual(before[mode]);
}, 25_000);
