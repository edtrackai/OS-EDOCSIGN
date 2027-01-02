import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { PDFDocument, degrees } from 'pdf-lib';
import { SENDER_CONFIRMATION, type Placement, type SealInput } from '../contract/index.js';
import { cases } from './certificate-cases.js';
import { engine, instant } from './fixtures.js';

// The sealed PDFs are from the code before it could sign PDFs. Without a signing certificate nothing may change.
// The certificates are from 0.10.0, which gave them a new layout.
const before = {
  signature_page: { sealed: 'd7e19047237c58f06dd8a5bf7a0b5176a23023995dd46d35b36bbb02573a49fe', certificate: '06fe24697dd4c00b2682127d40a2d92164c5d1b9301260c2156b197cd0d56b56' },
  fields: { sealed: '6ead57559d9bb41fe96a09f71dbe8a15dc3ebdc5189167121672d943d846a0b1', certificate: 'e282ea0ec9436b251803f3523fec985f8cd98fb47ae5ad4e946201ca84215978' },
} as const;
// From the code before the new layout of the certificate. It reads drawings too, and may not change how they are sealed.
const sealedBefore = {
  drawn: '87b5b1b3beb2fe1ba5e986938689e3e6cd7c7ad79e9e8f8ea3b6b03d52d2fc47',
  different_name: '454b14df3c3f4b74e0eb8d844cfcb3ea23bf3aff2054135de17e257ea7b70d1d',
  template: 'b08f7e92d5f05a675a465fe0ef5fda35377fa88c6a4077fa0898fbfd6bb00c06',
  filled_in: '7d42fd50f3f7967cd46da745572f25f0d45e663aebc1b75c2c3182174d740e7d',
};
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

it.each(Object.entries(sealedBefore))('seals the same bytes as before: %s', async (name, expected) => {
  const { sealed } = await engine.seal(await cases[name]!());
  expect(createHash('sha256').update(sealed).digest('hex')).toBe(expected);
}, 25_000);
