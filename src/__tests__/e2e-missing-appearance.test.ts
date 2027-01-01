import { expect,it } from 'vitest';
import { PDFDocument,PDFName,PDFString } from 'pdf-lib';
import { databaseUrl } from '../store/__tests__/database.js';
import { integration } from './integration-fixture.js';

it.skipIf(!databaseUrl)('refuses a stored form value without an appearance and tells the sender to print it',async()=>{
  const f=await integration();
  try{
    const service=await f.start(),{apiKey}=await f.account(service);
    const pdf=await PDFDocument.create(),page=pdf.addPage();
    const widget=pdf.context.register(pdf.context.obj({
      Type:'Annot',Subtype:'Widget',FT:'Tx',T:PDFString.of('Field'),
      V:PDFString.of('Stored value'),Rect:[10,10,90,30],P:page.ref,
    }));
    page.node.addAnnot(widget);
    pdf.catalog.set(PDFName.of('AcroForm'),pdf.context.obj({Fields:[widget]}));
    const bytes=await pdf.save({updateFieldAppearances:false});
    const response=await fetch(f.config.baseUrl+'/v1/documents?filename=form.pdf',{
      method:'POST',headers:{authorization:'Bearer '+apiKey,'content-type':'application/pdf','idempotency-key':'missing-appearance'},body:Buffer.from(bytes),
    });
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({error:{code:'document_incomplete_appearance',message:expect.stringMatching(/Print .* to a new PDF/i)}});
  }finally{await f.close();}
},20_000);
