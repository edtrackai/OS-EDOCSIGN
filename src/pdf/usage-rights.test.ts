import { expect, it } from 'vitest';
import { PDFDocument, PDFHexString, PDFName, PDFDict } from 'pdf-lib';
import { engine, fixture } from './fixtures.js';

const name = PDFName.of;
async function rightsDocument(method: 'UR' | 'UR3', indirect: boolean) {
  const pdf = await PDFDocument.create();
  pdf.addPage().drawText('Unsigned document');
  const signature = pdf.context.obj({
    Type: 'Sig', ByteRange: [0, 1, 2, 3], Contents: PDFHexString.of('0123'),
    Filter: 'Adobe.PPKLite', SubFilter: 'adbe.pkcs7.detached',
    Reference: [{ Type: 'SigRef', TransformMethod: method,
      TransformParams: { Type: 'TransformParams', V: '2.2', Document: ['FullSave'] },
      Data: pdf.context.getObjectRef(pdf.catalog)! }],
  });
  const perms = pdf.context.obj({ [method]: indirect ? pdf.context.register(signature) : signature });
  pdf.catalog.set(name('Perms'), indirect ? pdf.context.register(perms) : perms);
  return { pdf, signature, perms };
}

it.each([['UR', false], ['UR3', true]] as const)('accepts %s usage rights, removes them from the presented and sealed copies, and preserves the original', async (method, indirect) => {
  const { pdf } = await rightsDocument(method, indirect);
  const original = await pdf.save();
  const {sha256:originalSha256,presented,presentedSha256} = await engine.inspect(original);
  const input = await fixture(pdf);
  input.presented=presented; input.presentedSha256=presentedSha256; input.originalSha256=originalSha256;
  const untouched = Uint8Array.from(original);
  input.placement = { mode: 'fields', fields: [
    { id: 'box', signerId: 'one', type: 'signature', page: 1, x: 40, y: 40, width: 120, height: 30 },
  ] };
  const result = await engine.seal(input);
  expect(original).toEqual(untouched);
  expect((await PDFDocument.load(original)).catalog.lookup(name('Perms'), PDFDict).has(name(method))).toBe(true);
  for (const bytes of [presented,result.sealed]) {
    const cleaned = await PDFDocument.load(bytes);
    expect(cleaned.catalog.has(name('Perms'))).toBe(false);
    expect(cleaned.context.enumerateIndirectObjects().some(([, object]) => object instanceof PDFDict && object.has(name('ByteRange')))).toBe(false);
  }
  await expect(engine.inspect(result.sealed)).resolves.toMatchObject({ pages: [{ widthPt: expect.any(Number), heightPt: expect.any(Number) }] });
}, 15000);

it('refuses usage rights alongside a real signature, even an unreferenced one', async () => {
  const { pdf } = await rightsDocument('UR3', true);
  pdf.context.register(pdf.context.obj({ Type: 'Sig', ByteRange: [0, 1, 2, 3], Contents: PDFHexString.of('1234') }));
  await expect(engine.inspect(await pdf.save())).rejects.toMatchObject({ code: 'document_already_signed' });
});

it('refuses a filled signature field even when its value points to the usage-rights signature', async () => {
  const { pdf, perms } = await rightsDocument('UR3', true);
  pdf.context.register(pdf.context.obj({ FT: 'Sig', V: perms.get(name('UR3'))! }));
  await expect(engine.inspect(await pdf.save())).rejects.toMatchObject({ code: 'document_already_signed' });
});

it.each(['DocMDP', 'FieldMDP'])('refuses a %s transform alongside usage rights', async method => {
  const { pdf, signature } = await rightsDocument('UR3', false);
  signature.set(name('Reference'), pdf.context.obj([
    { Type: 'SigRef', TransformMethod: 'UR3', TransformParams: { Type: 'TransformParams' }, Data: pdf.context.getObjectRef(pdf.catalog)! },
    { Type: 'SigRef', TransformMethod: method },
  ]));
  await expect(engine.inspect(await pdf.save())).rejects.toMatchObject({ code: 'document_already_signed' });
});

it('refuses a certification signature without usage rights', async () => {
  const pdf = await PDFDocument.create(); pdf.addPage();
  pdf.catalog.set(name('Perms'), pdf.context.obj({ DocMDP: pdf.context.register(pdf.context.obj({ Type: 'Sig', ByteRange: [0, 1, 2, 3] })) }));
  await expect(engine.inspect(await pdf.save())).rejects.toMatchObject({ code: 'document_already_signed' });
});

it('refuses an ambiguous permission dictionary and an incorrectly located usage signature', async () => {
  const { pdf, signature, perms } = await rightsDocument('UR3', true);
  perms.set(name('Other'), pdf.context.obj(true));
  await expect(engine.inspect(await pdf.save())).rejects.toMatchObject({ code: 'document_already_signed' });
  pdf.catalog.delete(name('Perms'));
  pdf.catalog.set(name('Other'), signature);
  await expect(engine.inspect(await pdf.save())).rejects.toMatchObject({ code: 'document_already_signed' });
});

it.each(['XFA', 'JS'])('still refuses active content (%s) in a usage-rights document', async key => {
  const { pdf } = await rightsDocument('UR3', true);
  pdf.catalog.set(name(key), pdf.context.obj([]));
  await expect(engine.inspect(await pdf.save())).rejects.toMatchObject({ code: 'document_active_content' });
});
