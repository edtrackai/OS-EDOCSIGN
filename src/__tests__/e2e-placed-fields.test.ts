import { expect, it } from 'vitest';
import { PDFDocument, degrees } from 'pdf-lib';
import { makePng } from '../pdf/png-fixtures.js';
import { databaseUrl } from '../store/__tests__/database.js';
import { integration, until } from './integration-fixture.js';
import { SENDER_CONFIRMATION, type FieldInput } from '../contract/index.js';
import { signFromLink, sha256 } from '../../examples/outside-client/client.mjs';
import { measurePdf, assertPageGeometry, assertImagePosition, assertTextPosition } from '../../examples/outside-client/pdf-measurements.mjs';

it.skipIf(!databaseUrl)('places ordered typed and drawn signatures and dates on rotated and offset-crop pages', async () => {
  const f = await integration();
  try {
    const service = await f.start();
    const { client } = await f.account(service);
    const pdf = await PDFDocument.create();
    const rotated = pdf.addPage([400, 600]);
    rotated.setRotation(degrees(90));
    rotated.drawText('Rotated original', { x: 20, y: 550 });
    const cropped = pdf.addPage([480, 600]);
    cropped.setCropBox(35, 55, 400, 500);
    cropped.drawText('Cropped original', { x: 55, y: 520 });
    const bytes = await pdf.save();
    const original = await measurePdf(bytes);
    expect(original.map(page => [page.width, page.height, page.rotation, page.view])).toEqual([
      [600, 400, 90, [0, 0, 400, 600]], [400, 500, 0, [35, 55, 435, 555]],
    ]);
    const document = await client.uploadPdf(bytes, 'placed.pdf');
    const drawn: FieldInput = { signer: 'drawn', type: 'signature', page: 1, x: 64, y: 110, width: 140, height: 80 };
    const drawnDate: FieldInput = { signer: 'drawn', type: 'date', page: 1, x: 300, y: 92, width: 140, height: 32 };
    const typed: FieldInput = { signer: 'typed', type: 'signature', page: 2, x: 76, y: 92, width: 200, height: 40 };
    const typedDate: FieldInput = { signer: 'typed', type: 'date', page: 2, x: 230, y: 160, width: 120, height: 32 };
    const request = await client.createRequest({
      documentId: document.id, title: 'Placed signatures', senderName: 'Sender',
      signers: [
        { key: 'typed', name: 'Typed signer', email: 'typed@example.com', order: 1 },
        { key: 'drawn', name: 'Drawn signer', email: 'drawn@example.com', order: 2 },
      ],
      placement: { mode: 'fields', fields: [drawn, drawnDate, typed, typedDate] },
      senderConfirmation: { version: SENDER_CONFIRMATION.version, accepted: true, confirmedBy: 'Sender' },
    });
    const first = await until(() => f.mailbox('typed@example.com'));
    expect(f.mailbox('drawn@example.com')).toBeUndefined();
    await signFromLink(first);
    const second = await until(() => f.mailbox('drawn@example.com'));
    const png = makePng(2, 8, false, false).png;
    await signFromLink(second, { method: 'drawn', imagePng: 'data:image/png;base64,' + png.toString('base64') });
    const completed = await until(async () => {
      const value = await client.getRequest(request.id);
      return value.status === 'completed' ? value : undefined;
    });
    const sealedBytes = await client.download(request.id, 'sealed');
    expect(sha256(sealedBytes)).toBe(completed.hashes.sealed);
    const sealed = await measurePdf(sealedBytes);
    expect(sealed).toHaveLength(2);
    sealed.forEach((page, i) => assertPageGeometry(original[i]!, page));
    const [page1, page2] = sealed;
    expect(page1!.images).toHaveLength(1);
    expect(page2!.images).toHaveLength(0);
    const date1 = completed.signers.find(signer => signer.key === 'drawn')!.signedAt!.slice(0, 10) + ' UTC';
    const date2 = completed.signers.find(signer => signer.key === 'typed')!.signedAt!.slice(0, 10) + ' UTC';
    expect(page1!.texts.map(mark => mark.text)).toEqual(['Rotated original', date1]);
    expect(page2!.texts.map(mark => mark.text)).toEqual(['Cropped original', 'Typed signer', date2]);
    expect(page1!.texts[0]).toEqual(original[0]!.texts[0]);
    expect(page2!.texts[0]).toEqual(original[1]!.texts[0]);
    assertImagePosition(page1!.images[0]!, drawn, [94, 110, 174, 190]);
    assertTextPosition(page1!.texts[1]!, drawnDate, [300, 116]);
    assertTextPosition(page2!.texts[1]!, typed, [76, 122]);
    assertTextPosition(page2!.texts[2]!, typedDate, [230, 184]);
    console.log('Placed API measurements', JSON.stringify({
      rotatedImage: page1!.images[0]!.bounds,
      rotatedDate: { baseline: page1!.texts[1]!.baseline, bounds: page1!.texts[1]!.bounds },
      croppedSignature: { baseline: page2!.texts[1]!.baseline, bounds: page2!.texts[1]!.bounds },
      croppedDate: { baseline: page2!.texts[2]!.baseline, bounds: page2!.texts[2]!.bounds },
    }));
  } finally { await f.close(); }
}, 45_000);
