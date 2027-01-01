import { PDFDocument } from 'pdf-lib';
import { createPdfEngine } from './index.js';
import { SENDER_CONFIRMATION, type SealInput } from '../contract/index.js';

export const engine = createPdfEngine();
export const instant = '2026-01-01T12:00:00.000Z';
export async function fixture(pdf?: PDFDocument): Promise<SealInput> {
  if (!pdf) { pdf = await PDFDocument.create(); pdf.addPage([400,500]); }
  const original = await pdf.save();
  const { sha256: originalSha256, presented, presentedSha256 } = await engine.inspect(original);
  return {
    requestId: 'request', title: 'Example document', senderName: 'Sender', account: {id:'account',name:'Example account'}, confirmedBy: 'Confirming person',
    presented, presentedSha256, originalSha256,
    placement: { mode: 'signature_page' }, allSignedAt: instant, evidence: [{ id: 'created', type: 'created', occurredAt: instant, documentSha256: presentedSha256, signerId: null, apiKeyId: null, ip: null, userAgent: null, signature: null, files: null, reason: null, statement: { version: SENDER_CONFIRMATION.version, text: SENDER_CONFIRMATION.statement, agreedBy: 'Confirming person' } }],
    signers: [{ signerId: 'one', name: 'Épreuve', email: 'shared@example.com', signedAt: instant, ip: '192.0.2.1', signature: { method: 'typed', typedName: 'Épreuve' } }],
  };
}
