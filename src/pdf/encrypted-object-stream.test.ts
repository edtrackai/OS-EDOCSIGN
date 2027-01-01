import { createHash, randomBytes } from 'node:crypto';
import { expect, it } from 'vitest';
import { PDFDocument, PDFHexString } from 'pdf-lib';
import { engine } from './fixtures.js';

// Standard security handler, revision 3. Encryption is used only to generate
// a small real fixture; production never attempts to decrypt a PDF.
const pad = Buffer.from('28bf4e5e4e758a4164004e56fffa01082e2e00b6d0683e802f0ca9fe6453697a', 'hex');
const md5 = (data: Uint8Array) => createHash('md5').update(data).digest();
function rc4(key: Buffer, data: Buffer) {
  const state = Array.from({ length: 256 }, (_, i) => i);
  let j = 0;
  for (let i = 0; i < 256; i++) {
    j = (j + state[i]! + key[i % key.length]!) & 255;
    [state[i], state[j]] = [state[j]!, state[i]!];
  }
  let i = 0; j = 0;
  return Buffer.from(data.map(value => {
    i = (i + 1) & 255; j = (j + state[i]!) & 255;
    [state[i], state[j]] = [state[j]!, state[i]!];
    return value ^ state[(state[i]! + state[j]!) & 255]!;
  }));
}
function rounds(key: Buffer, data: Buffer) {
  for (let i = 0; i < 20; i++) data = rc4(Buffer.from(key.map(value => value ^ i)), data);
  return data;
}
function stretch(value: Buffer) {
  for (let i = 0; i < 50; i++) value = md5(value);
  return value;
}

it('classifies encrypted compressed object streams without decoding their contents', async () => {
  const pdf = await PDFDocument.create(); pdf.addPage();
  const id = randomBytes(16), owner = rounds(stretch(md5(randomBytes(32))), pad);
  const permissions = Buffer.alloc(4); permissions.writeInt32LE(-4);
  const key = stretch(md5(Buffer.concat([pad, owner, permissions, id])));
  const user = Buffer.concat([rounds(key, md5(Buffer.concat([pad, id]))), randomBytes(16)]);
  pdf.context.trailerInfo.ID = pdf.context.obj([PDFHexString.of(id.toString('hex')), PDFHexString.of(id.toString('hex'))]);
  pdf.context.trailerInfo.Encrypt = pdf.context.register(pdf.context.obj({
    Filter: 'Standard', V: 2, R: 3, Length: 128, P: -4,
    O: PDFHexString.of(owner.toString('hex')), U: PDFHexString.of(user.toString('hex')),
  }));
  const bytes = Buffer.from(await pdf.save({ useObjectStreams: true }));
  const text = bytes.toString('latin1');
  const stream = /(\d+) 0 obj\n<<(?=[\s\S]*?\/Type \/ObjStm)(?:(?!>>)[\s\S])*?\/Length (\d+)(?:(?!>>)[\s\S])*?>>\nstream\n/g;
  let count = 0;
  for (const match of text.matchAll(stream)) {
    if (!match[0].includes('/Type /ObjStm')) continue;
    const object = Number(match[1]), size = Number(match[2]);
    const suffix = Buffer.alloc(5); suffix.writeUIntLE(object, 0, 3);
    const objectKey = md5(Buffer.concat([key, suffix]));
    const offset = match.index! + match[0].length;
    rc4(objectKey, bytes.subarray(offset, offset + size)).copy(bytes, offset);
    count++;
  }
  expect(count).toBeGreaterThan(0);
  await expect(engine.inspect(bytes)).rejects.toMatchObject({ code: 'document_encrypted' });
}, 15000);

it('does not mistake text containing an Encrypt token for an encryption trailer', async () => {
  const pdf = await PDFDocument.create();
  pdf.addPage().drawText('/Encrypt 42 0 R');
  await expect(engine.inspect(await pdf.save())).resolves.toMatchObject({ pages: expect.any(Array) });
});
