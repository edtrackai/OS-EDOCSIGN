import { expect, it } from 'vitest';
import { PDFDocument, PDFDict, PDFName, PDFHexString } from 'pdf-lib';
import { databaseUrl } from '../store/__tests__/database.js';
import { integration, until } from './integration-fixture.js';
import { SENDER_CONFIRMATION } from '../contract/index.js';
import { signFromLink, sha256 } from '../../examples/outside-client/client.mjs';

function hasUsageRights(pdf: PDFDocument) {
  const perms=pdf.catalog.lookupMaybe(PDFName.of('Perms'),PDFDict);
  return Boolean(perms?.has(PDFName.of('UR')) || perms?.has(PDFName.of('UR3')));
}
it.skipIf(!databaseUrl)('keeps the court-style original and strips Adobe usage rights before presenting and sealing', async () => {
  const f=await integration();
  try {
    const service=await f.start();
    const {client}=await f.account(service);
    const pdf=await PDFDocument.create();
    pdf.addPage().drawText('Court form');
    const usage=pdf.context.register(pdf.context.obj({
      Type:'Sig', Filter:'Adobe.PPKLite', SubFilter:'adbe.pkcs7.detached',
      ByteRange:[0,1,2,3], Contents:PDFHexString.of('00'),
      Reference:[{Type:'SigRef',TransformMethod:'UR3',TransformParams:{Type:'TransformParams',V:'2.2',Document:['FullSave']},Data:pdf.context.getObjectRef(pdf.catalog)!}],
    }));
    pdf.catalog.set(PDFName.of('Perms'),pdf.context.obj({UR3:usage}));
    const original=await pdf.save();
    expect(hasUsageRights(await PDFDocument.load(original))).toBe(true);
    const doc=await client.uploadPdf(original,'court-form.pdf');
    const record=await client.createRequest({
      documentId:doc.id,title:'Court form',senderName:'Sender',
      signers:[{key:'one',name:'Signer',email:'court@example.com',order:1}],
      senderConfirmation:{version:SENDER_CONFIRMATION.version,accepted:true,confirmedBy:'Sender'},
    });
    expect(sha256(await client.download(record.id,'original'))).toBe(sha256(original));
    const presented=await client.download(record.id,'presented');
    expect(hasUsageRights(await PDFDocument.load(presented))).toBe(false);
    expect(sha256(presented)).toBe(doc.presentedSha256);
    await signFromLink(await until(() => f.mailbox('court@example.com')));
    await until(async()=> (await client.getRequest(record.id)).status==='completed'?true:undefined);
    expect(hasUsageRights(await PDFDocument.load(await client.download(record.id,'sealed')))).toBe(false);
  } finally {await f.close();}
}, 45_000);
