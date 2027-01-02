import { randomInt } from 'node:crypto';
import { expect, it } from 'vitest';
import { PDFDocument, PDFName, PDFNumber, degrees } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { engine, fixture, instant } from '../../pdf/fixtures.js';
import { identity } from './certificates.js';
import { opensslAccepts, signerFor, takeApart } from './judge.js';

const root = identity('Example root', { algorithm: 'RS256', kind: 'authority' });
const between = identity('Example issuer', { kind: 'authority', issuer: root });

it.each(['RS256', 'ES256', 'ES384'] as const)('OpenSSL accepts both finished PDFs with a %s key', async algorithm => {
  const signer = signerFor([identity('Example seal', { algorithm, issuer: between }), between]);
  const files = await engine.seal(await fixture(), { signer, signedAt: instant });
  for (const pdf of [files.sealed, files.certificate]) {
    const { start, end, length, place, signature } = takeApart(pdf);
    expect(end + length).toBe(pdf.length);
    expect(place).toMatch(/^<[0-9a-f]+>$/);
    expect(signature.subarray(4 + signature.readUInt16BE(2)).every(byte => byte === 0)).toBe(true);
    expect(Buffer.from(pdf.subarray(0, start)).toString('latin1')).toContain('/SubFilter /ETSI.CAdES.detached /M (D:20260101120000Z)');
    expect(await opensslAccepts(pdf, root)).toBe(true);
    expect(await opensslAccepts(pdf, identity('Somebody else', { kind: 'authority' }))).toBe(false);
  }
}, 40_000);

it('notices any change outside the place of the signature', async () => {
  const signer = signerFor([identity('Example seal', { issuer: root })]);
  const { sealed } = await engine.seal(await fixture(), { signer, signedAt: instant });
  const { start, end } = takeApart(sealed);
  for (let round = 0; round < 25; round++) {
    const at = round % 2 ? randomInt(0, start) : randomInt(end, sealed.length), changed = Buffer.from(sealed);
    changed[at]! ^= 1 << randomInt(8);
    // A change in the ranges themselves can also make them unreadable.
    const accepted = await Promise.resolve().then(() => opensslAccepts(changed, root)).catch(() => false);
    expect(accepted, `byte ${at} of ${sealed.length}`).toBe(false);
  }
}, 40_000);

it('signs rotated and scaled pages, and is not fooled by a document that contains the same words', async () => {
  const pdf = await PDFDocument.create();
  for (let index = 0; index < 8; index++) {
    const page = pdf.addPage([300, 400]);
    page.setRotation(degrees(90 * (index % 4)));
    if (index % 2) page.node.set(PDFName.of('UserUnit'), PDFNumber.of(2));
    // Uncompressed, so that the finished file holds it literally.
    page.node.set(PDFName.of('Contents'), pdf.context.register(pdf.context.stream('% /ByteRange [0                                 ] /Contents <0000000000000000>\n0 0 10 10 re f')));
  }
  const signer = signerFor([identity('Example seal', { issuer: root })]);
  const { sealed } = await engine.seal(await fixture(pdf), { signer, signedAt: instant });
  expect(await opensslAccepts(sealed, root)).toBe(true);
  expect((await PDFDocument.load(sealed)).getPageCount()).toBe(9);
}, 30_000);

it('names the signing certificate in quotation marks on the certificate, and the hash of the signed PDF', async () => {
  const signer = signerFor([identity('Seal “of” Example', { issuer: root })]);
  const files = await engine.seal(await fixture(), { signer, signedAt: instant });
  const doc = await getDocument({ data: new Uint8Array(files.certificate) }).promise;
  try {
    let text = '';
    for (let page = 1; page <= doc.numPages; page++) text += (await (await doc.getPage(page)).getTextContent()).items.map(item => 'str' in item ? item.str : '').join(' ') + ' ';
    text = text.replace(/\s+/g, ' ');
    expect(text).toContain(files.sealedSha256);
    expect(text).toContain('Signing certificate of the service “O=Example Organisation, CN=Seal "of" Example”');
    expect(text).toContain('Issued by “O=Example Organisation, CN=Example root”');
    expect(text).toContain(signer.certificate.serialNumber);
    expect(text).toContain(signer.certificate.sha256);
  } finally { await doc.cleanup(); }
}, 30_000);

it('refuses a finished PDF that is uploaded again', async () => {
  const signer = signerFor([identity('Example seal')]);
  const { sealed, certificate } = await engine.seal(await fixture(), { signer, signedAt: instant });
  await expect(engine.inspect(sealed)).rejects.toMatchObject({ code: 'document_already_signed' });
  await expect(engine.inspect(certificate)).rejects.toMatchObject({ code: 'document_already_signed' });
}, 30_000);

it('takes no place in the PDF queue while it waits for a signature', async () => {
  const signer = signerFor([identity('Example seal')]), input = await fixture();
  let release!: () => void, waiting = 0;
  const hold = new Promise<void>(resolve => { release = resolve; });
  const slow = { ...signer, sign: async (...args: Parameters<typeof signer.sign>) => { waiting++; await hold; return signer.sign(...args); } };
  const jobs = [1, 2, 3].map(() => engine.seal(input, { signer: slow, signedAt: instant }));
  try {
    await expect.poll(() => waiting, { timeout: 20_000 }).toBe(3);
    await engine.seal(input);
  } finally { release(); }
  await Promise.all(jobs);
}, 50_000);

it('says so when the signature is larger than its place', async () => {
  const signer = signerFor([identity('Example seal')]);
  await expect(engine.seal(await fixture(), { signer: { ...signer, reservedBytes: 300 }, signedAt: instant })).rejects.toMatchObject({ code: 'unavailable', cause: { code: 'EPDF_SIGNATURE_TOO_LARGE' } });
}, 30_000);

it('never gives away a file whose place, ranges or signature are not right', async () => {
  const signer = signerFor([identity('Example seal')]), input = await fixture();
  const spoil = (change: (pdf: Parameters<typeof signer.sign>[0]) => void) => engine.seal(input, { signedAt: instant, signer: { ...signer, sign: pdf => { change(pdf); return signer.sign(pdf); } } });
  await expect(spoil(pdf => { pdf.end += 1; })).rejects.toMatchObject({ code: 'internal_error' });
  await expect(spoil(pdf => { pdf.start += 2; })).rejects.toMatchObject({ code: 'internal_error' });
  await expect(spoil(pdf => { pdf.bytes[pdf.start - 30]! ^= 1; })).rejects.toMatchObject({ code: 'internal_error' });
}, 40_000);
