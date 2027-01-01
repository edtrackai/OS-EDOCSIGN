import { expect, it } from 'vitest';
import { PDFDocument, PDFName } from 'pdf-lib';
import { engine } from './fixtures.js';

it('refuses unreadable documents', async () => {
  await expect(engine.inspect(new Uint8Array([1,2,3]))).rejects.toMatchObject({ code: 'document_unreadable' });
}, 15000);
for (const [key, value, code] of [
  ['ByteRange', [0,1,2,3], 'document_already_signed'], ['DocMDP', {}, 'document_already_signed'],
  ['XFA', [], 'document_active_content'], ['JS', 'test', 'document_active_content'], ['S', 'Launch', 'document_active_content'],
] as const) {
  it(`refuses ${key}`, async () => {
    const pdf = await PDFDocument.create(); pdf.addPage();
    pdf.catalog.set(PDFName.of(key), pdf.context.obj(value as never));
    await expect(engine.inspect(await pdf.save())).rejects.toMatchObject({ code });
  });
}
it('refuses too many pages', async () => {
  const pdf = await PDFDocument.create();
  for (let i=0; i<201; i++) pdf.addPage();
  await expect(engine.inspect(await pdf.save())).rejects.toMatchObject({ code: 'document_too_many_pages' });
}, 15000);
it('rejects boxes beyond the page and missing pages', () => {
  const pages = [{widthPt:100,heightPt:100}];
  for (const page of [1,2]) expect(() => engine.assertPlacement(pages,{mode:'fields',fields:[{page,signer:'one',type:'signature',x:90,y:0,width:60,height:20}]},[])).toThrowError(expect.objectContaining({code:'field_out_of_bounds'}));
}, 15000);
it('refuses a valued signature field and an encryption dictionary', async () => {
  const signed = await PDFDocument.create(); signed.addPage();
  signed.context.register(signed.context.obj({ FT: 'Sig', V: { Type: 'Sig' } }));
  await expect(engine.inspect(await signed.save())).rejects.toMatchObject({code:'document_already_signed'});
  const encrypted = await PDFDocument.create(); encrypted.addPage();
  encrypted.context.trailerInfo.Encrypt = encrypted.context.register(encrypted.context.obj({ Filter: 'Standard' }));
  await expect(engine.inspect(await encrypted.save())).rejects.toMatchObject({code:'document_encrypted'});
}, 15000);
