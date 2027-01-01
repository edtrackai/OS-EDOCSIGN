import { expect, it } from 'vitest';
import { PDFDocument, PDFName, PDFString } from 'pdf-lib';
import { databaseUrl } from '../store/__tests__/database.js';
import { integration } from './integration-fixture.js';

it.skipIf(!databaseUrl)('refuses an otherwise ordinary PDF with a switched-off layer', async () => {
  const f=await integration();
  try {
    const service=await f.start();
    const {client}=await f.account(service);
    const pdf=await PDFDocument.create();
    const page=pdf.addPage();
    const group=pdf.context.register(pdf.context.obj({Type:'OCG',Name:PDFString.of('Hidden layer')}));
    pdf.catalog.set(PDFName.of('OCProperties'),pdf.context.obj({OCGs:[group],D:{BaseState:'ON',OFF:[group]}}));
    page.node.set(PDFName.of('Resources'),pdf.context.obj({Properties:{Layer:group}}));
    page.node.set(PDFName.of('Contents'),pdf.context.register(pdf.context.flateStream('/OC /Layer BDC 0 0 1 rg 10 10 50 50 re f EMC')));
    await expect(client.uploadPdf(await pdf.save(),'hidden-layer.pdf')).rejects.toMatchObject({status:422,code:'document_hidden_content'});
  } finally {await f.close();}
}, 20_000);
