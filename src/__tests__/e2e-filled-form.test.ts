import { expect, it } from 'vitest';
import { PDFDict, PDFDocument, PDFName } from 'pdf-lib';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { databaseUrl } from '../store/__tests__/database.js';
import { integration, until } from './integration-fixture.js';
import { SENDER_CONFIRMATION, SIGNER_CONSENT_VERSION, SigningViewSchema } from '../contract/index.js';
import { filledForm } from '../../examples/outside-client/filled-form.mjs';
import { measurePdf } from '../../examples/outside-client/pdf-measurements.mjs';
import { sha256 } from '../../examples/outside-client/client.mjs';

const fontData = join(dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json')),'standard_fonts')+'/';
async function renderFirst(bytes: Uint8Array) {
  const task=getDocument({data:new Uint8Array(bytes),standardFontDataUrl:fontData});
  try {
    const doc=await task.promise, page=await doc.getPage(1), viewport=page.getViewport({scale:1});
    const factory=doc.canvasFactory as {create(width:number,height:number):{canvas:NonNullable<Parameters<typeof page.render>[0]['canvas']>,context:NonNullable<Parameters<typeof page.render>[0]['canvasContext']>}};
    const {canvas,context}=factory.create(viewport.width,viewport.height);
    await page.render({canvas,canvasContext:context,viewport}).promise;
    return Buffer.from(context.getImageData(0,0,viewport.width,viewport.height).data);
  }finally{await task.destroy();}
}
async function assertPlain(bytes: Uint8Array) {
  const pdf=await PDFDocument.load(bytes,{updateMetadata:false});
  expect(pdf.catalog.has(PDFName.of('AcroForm'))).toBe(false);
  const annotations=pdf.getPage(0).node.Annots()!;
  expect(annotations.size()).toBe(1);
  expect(annotations.lookup(0,PDFDict).lookup(PDFName.of('Subtype'))).toBe(PDFName.of('Link'));
  expect(pdf.catalog.lookupMaybe(PDFName.of('Names'),PDFDict)?.has(PDFName.of('EmbeddedFiles'))??false).toBe(false);
}

it.skipIf(!databaseUrl)('preserves the visible form and note appearances through upload, signer download and sealing',async()=>{
  const f=await integration();
  try{
    const service=await f.start(),{client}=await f.account(service);
    const original=await filledForm();
    const originalPdf=await PDFDocument.load(original);
    expect(originalPdf.getForm().getTextField('Reference').getText()).toBe('Filled value 42');
    expect(originalPdf.getForm().getCheckBox('Confirmed').isChecked()).toBe(true);
    const document=await client.uploadPdf(original,'filled-form.pdf');
    const request=await client.createRequest({
      documentId:document.id,title:'Filled form',senderName:'Sender',
      signers:[{key:'one',name:'Signer',email:'form@example.com',order:1}],
      senderConfirmation:{version:SENDER_CONFIRMATION.version,accepted:true,confirmedBy:'Sender'},
    });
    const link=new URL(await until(()=>f.mailbox('form@example.com')));
    const endpoint=new URL('/link'+link.pathname,link.origin);
    const headers={authorization:'Bearer '+new URLSearchParams(link.hash.slice(1)).get('t')};
    const viewResponse=await fetch(endpoint,{headers});
    expect(viewResponse.status).toBe(200);
    const view=SigningViewSchema.parse(await viewResponse.json());
    const fileResponse=await fetch(endpoint.href+'/document',{headers});
    expect(fileResponse.status).toBe(200);
    const presented=new Uint8Array(await fileResponse.arrayBuffer());
    expect(sha256(presented)).toBe(view.documentSha256);
    expect(sha256(presented)).toBe(document.presentedSha256);
    expect(sha256(await client.download(request.id,'original'))).toBe(sha256(original));
    await assertPlain(presented);
    expect((await measurePdf(presented))[0]!.texts.map(mark=>mark.text).join(' ')).toContain('Filled value 42');
    const image=await renderFirst(original);
    expect(await renderFirst(presented)).toEqual(image);

    const accepted=await fetch(endpoint,{method:'POST',headers:{...headers,'content-type':'application/json'},body:JSON.stringify({
      signature:{method:'typed',typedName:'Signer'},
      consent:{version:SIGNER_CONSENT_VERSION,accepted:true},documentSha256:view.documentSha256,printedDate:view.printedDate,
    })});
    expect(accepted.status).toBe(204);
    const completed=await until(async()=>{const current=await client.getRequest(request.id);return current.status==='completed'?current:undefined;});
    const sealed=await client.download(request.id,'sealed');
    expect(sha256(sealed)).toBe(completed.hashes.sealed);
    await assertPlain(sealed);
    expect((await measurePdf(sealed))[0]!.texts.map(mark=>mark.text).join(' ')).toContain('Filled value 42');
    expect(await renderFirst(sealed)).toEqual(image);
  }finally{await f.close();}
},45_000);
