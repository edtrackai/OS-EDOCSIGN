import { expect, it } from 'vitest';
import { PDFDocument, PDFName, PDFArray } from 'pdf-lib';
import { engine } from './fixtures.js';

async function compressedObject(expanded: number): Promise<Uint8Array> {
  const pdf = await PDFDocument.create(); pdf.addPage();
  const header = Buffer.from('10000 0 ');
  const body = Buffer.alloc(expanded, 32);
  body.write('null');
  pdf.context.register(pdf.context.flateStream(Buffer.concat([header, body]), {Type:'ObjStm',N:1,First:header.length}));
  return pdf.save({useObjectStreams:false});
}

it('caps object stream expansion even if the compressed file is small', async () => {
  const small = await compressedObject(1024);
  expect((await engine.inspect(small)).pages).toHaveLength(1);
  const large = await compressedObject(40 * 1024 * 1024);
  expect(large.length).toBeLessThan(100_000);
  await expect(engine.inspect(large)).rejects.toMatchObject({code:'document_unreadable'});
  expect((await engine.inspect(small)).pages).toHaveLength(1);
}, 10000);

it('refuses deeply nested arrays promptly and remains healthy', async () => {
  const normal = await PDFDocument.create(); normal.addPage();
  const bytes = await normal.save({useObjectStreams:false});
  const nested = (depth: number) => Buffer.concat([bytes,Buffer.from(`10000 0 obj\n${'['.repeat(depth)}0${']'.repeat(depth)}\nendobj\n`)]);
  expect((await engine.inspect(nested(10))).pages).toHaveLength(1);
  const deep = nested(20000);
  await expect(engine.inspect(deep)).rejects.toMatchObject({code:'document_unreadable'});
  expect((await engine.inspect(bytes)).pages).toHaveLength(1);
}, 10000);

it('refuses a looping page tree promptly and remains healthy', async () => {
  const pdf = await PDFDocument.create(); pdf.addPage();
  const good = await pdf.save({useObjectStreams:false});
  const pageTree = pdf.catalog.Pages();
  const kids = pageTree.lookup(PDFName.of('Kids'), PDFArray);
  kids.push(pdf.catalog.get(PDFName.of('Pages'))!);
  await expect(engine.inspect(await pdf.save({useObjectStreams:false}))).rejects.toMatchObject({code:'document_unreadable'});
  expect((await engine.inspect(good)).pages).toHaveLength(1);
}, 10000);
