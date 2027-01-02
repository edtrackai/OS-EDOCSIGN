import { expect, it } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { engine, fixture } from './fixtures.js';

it('seals 20 distinct signers sharing an email, with deterministic output and a separate certificate', async () => {
  const input = await fixture();
  const first = input.signers[0]!;
  input.signers = Array.from({ length:20 }, (_, i) => ({ ...first, signerId: String(i), name: `Signer ${i}`, signature: {method:'typed',typedName:`Mark ${i}`} }));
  const result = await engine.seal(input);
  expect(await engine.seal(input)).toEqual(result);
  expect((await PDFDocument.load(result.sealed)).getPageCount()).toBe(6);
  const doc = await getDocument({data:result.sealed}).promise;
  try {
    for (let page=2; page<=6; page++) {
      const items = (await (await doc.getPage(page)).getTextContent()).items;
      for (let i=0;i<4;i++) expect(items).toContainEqual(expect.objectContaining({str:`Mark ${(page-2)*4+i}`}));
    }
  } finally { await doc.cleanup(); }
  const cert = await getDocument({data:result.certificate}).promise;
  try {
    const pages = await Promise.all(Array.from({ length: cert.numPages }, async (_, i) => (await (await cert.getPage(i+1)).getTextContent()).items.map(item => 'str' in item ? item.str : '').join(' ')));
    const text = pages.join(' ');
    expect(text).toContain('Confirming person'); expect(text).toContain(input.originalSha256); expect(text).toContain(input.presentedSha256); expect(text).toContain(result.sealedSha256);
  } finally { await cert.cleanup(); }
}, 25000);
it('finishes with every reminder that there can be, and says on the certificate what they are', async () => {
  const input = await fixture();
  const first = input.signers[0]!, event = input.evidence[0]!;
  input.signers = Array.from({ length:20 }, (_, i) => ({ ...first, signerId: String(i), name: `Signer ${i}` }));
  input.evidence = [event, ...Array.from({ length:100 }, (_, i) => ({ ...event, id: `evt_reminder${i}`, type: 'reminded' as const, signerId: String(i%20), statement: null, signature: null, reason: null }))];
  const { certificate } = await engine.seal(input);
  const doc = await getDocument({data:certificate}).promise;
  try {
    let text = '';
    for (let page=1; page<=doc.numPages; page++) text += (await (await doc.getPage(page)).getTextContent()).items.map(item => 'str' in item ? item.str : '').join(' ');
    expect(text.match(/reminder accepted by mail server/gi)).toHaveLength(100);
    expect(text).toContain('evt_reminder99');
  } finally { await doc.cleanup(); }
}, 25000);
it('refuses a changed presented document', async () => {
  const input = await fixture(); input.presentedSha256 = '0'.repeat(64);
  await expect(engine.seal(input)).rejects.toMatchObject({code:'document_unreadable'});
}, 25000);
it('refuses a fake PNG', async () => {
  const input = await fixture(); input.signers[0]!.signature = {method:'drawn',imagePng:new Uint8Array([1,2,3])};
  await expect(engine.seal(input)).rejects.toMatchObject({code:'document_unreadable'});
}, 25000);
it('refuses a kind of box that it does not know, instead of printing something else', async () => {
  const input = await fixture();
  input.placement = {mode:'fields',fields:[{id:'box',signerId:'one',type:'stamp' as 'date',page:1,x:40,y:60,width:160,height:20}]};
  await expect(engine.seal(input)).rejects.toMatchObject({code:'internal_error'});
}, 25000);
