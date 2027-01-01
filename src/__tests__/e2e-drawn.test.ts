import { expect, it } from 'vitest';
import { PDFDocument, PDFDict, PDFName } from 'pdf-lib';
import { makePng } from '../pdf/png-fixtures.js';
import { databaseUrl } from '../store/__tests__/database.js';
import { integration, until } from './integration-fixture.js';
import { signFromLink, sha256 } from '../../examples/outside-client/client.mjs';

it.skipIf(!databaseUrl)('rejects unsupported typed name and accepts a drawn signature from the same link', async () => {
  const f = await integration();
  try {
    const service = await f.start();
    const { client } = await f.account(service);
    const request = await f.request(client);
    const link = await until(() => f.mailbox('signer@example.com'));
    await expect(signFromLink(link, { method: 'typed', typedName: 'محمد', nameDifferenceAccepted: true })).rejects.toMatchObject({ status: 400 });
    const png = makePng(2, 8, false, false).png;
    await signFromLink(link, { method: 'drawn', imagePng: 'data:image/png;base64,' + png.toString('base64') });
    const completed = await until(async () => { const value = await client.getRequest(request.id); return value.status === 'completed' ? value : undefined; });
    const sealed = await client.download(request.id, 'sealed');
    expect(sha256(sealed)).toBe(completed.hashes.sealed);
    const pdf = await PDFDocument.load(sealed);
    const images = pdf.getPage(1).node.Resources()!.lookup(PDFName.of('XObject'), PDFDict);
    expect(images.keys()).toHaveLength(1);
  } finally { await f.close(); }
}, 45_000);
