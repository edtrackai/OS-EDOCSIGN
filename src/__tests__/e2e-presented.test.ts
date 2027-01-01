import { expect, it } from 'vitest';
import { databaseUrl } from '../store/__tests__/database.js';
import { integration, until } from './integration-fixture.js';
import { SENDER_CONFIRMATION } from '../contract/index.js';
import { signFromLink, sha256 } from '../../examples/outside-client/client.mjs';
import { measurePdf } from '../../examples/outside-client/pdf-measurements.mjs';

// Small synthetic document revisions, with numbered objects and an ordinary xref table.
function revisionPdf(incremental: boolean): Uint8Array {
  const stream = (words: string) => {
    const data = 'BT /F1 18 Tf 40 250 Td (' + words + ') Tj ET';
    return `<< /Length ${data.length} >>\nstream\n${data}\nendstream`;
  };
  const bodies = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 300] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    stream('First version'),
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = bodies.map((body, index) => {
    const offset = pdf.length;
    pdf += `${index + 1} 0 obj\n${body}\nendobj\n`;
    return offset;
  });
  const revised = `5 0 obj\n${stream('Latest version')}\nendobj\n`;
  if (!incremental) pdf += revised;
  const xref = pdf.length;
  pdf += 'xref\n0 6\n0000000000 65535 f \n' + offsets.map(offset => String(offset).padStart(10, '0') + ' 00000 n \n').join('');
  pdf += `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  if (incremental) {
    const offset = pdf.length;
    pdf += revised;
    const nextXref = pdf.length;
    pdf += `xref\n5 1\n${String(offset).padStart(10, '0')} 00000 n \ntrailer\n<< /Size 6 /Root 1 0 R /Prev ${xref} >>\nstartxref\n${nextXref}\n%%EOF\n`;
  }
  return Buffer.from(pdf, 'ascii');
}

for (const incremental of [false, true]) {
  it.skipIf(!databaseUrl)(incremental ? 'presents and seals the latest incremental PDF revision' : 'refuses an ambiguous PDF when duplicate objects disagree', async () => {
    const f = await integration();
    try {
      const service = await f.start();
      const { client } = await f.account(service);
      const original = revisionPdf(incremental);
      const initial = await measurePdf(original);
      expect(initial[0]!.texts.map(mark => mark.text)).toEqual([incremental ? 'Latest version' : 'First version']);
      if(!incremental){
        // The reviewed PDF engine now refuses unlinked duplicate object definitions.
        await expect(client.uploadPdf(original,'revision.pdf')).rejects.toMatchObject({status:422,code:'document_unreadable'});
        expect((await client.listRequests()).data).toEqual([]);
        return;
      }
      const document = await client.uploadPdf(original, 'revision.pdf');
      expect(document.sha256).toBe(sha256(original));
      const request = await client.createRequest({
        documentId: document.id, title: 'Document revision', senderName: 'Sender',
        signers: [{key: 'one', name: 'Signer', email: 'signer@example.com', order: 1}],
        senderConfirmation: { version: SENDER_CONFIRMATION.version, accepted: true, confirmedBy: 'Sender' },
      });
      const presented = await client.download(request.id, 'presented');
      expect(sha256(presented)).toBe(document.presentedSha256);
      expect(sha256(await client.download(request.id, 'original'))).toBe(document.sha256);
      const view = await signFromLink(await until(() => f.mailbox('signer@example.com')));
      expect(view.documentSha256).toBe(document.presentedSha256);
      const clean = await measurePdf(presented);
      expect(clean[0]!.texts.map(mark => mark.text)).toEqual(['Latest version']);
      const completed = await until(async () => {
        const value = await client.getRequest(request.id);
        return value.status === 'completed' ? value : undefined;
      });
      const sealed = await measurePdf(await client.download(request.id, 'sealed'));
      expect(sealed[0]!.texts).toEqual(clean[0]!.texts);
      expect(completed.hashes.presented).toBe(document.presentedSha256);
      expect((await client.evidence(request.id)).every(event => event.documentSha256 === document.presentedSha256)).toBe(true);
      const certificate = await measurePdf(await client.download(request.id, 'certificate'));
      const text = certificate.flatMap(page => page.texts.map(mark => mark.text)).join(' ');
      expect(text).toContain('Uploaded original SHA-256');
      expect(text).toContain('Presented document SHA-256');
      expect(text).toContain(document.sha256);
      expect(text).toContain(document.presentedSha256);
    } finally { await f.close(); }
  }, 45_000);
}
