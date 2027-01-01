import { expect, it } from 'vitest';
import { PDFDocument, PDFName, PDFNumber } from 'pdf-lib';
import { deflateSync } from 'node:zlib';
import { engine } from './fixtures.js';
import { formatDate, canPrintName } from './index.js';
import { assemble, header, chunk, end } from './png-fixtures.js';

it('refuses faint and one-dot drawings and symbol-only typed signatures', async () => {
  const png=(dots:number, shade:number)=>{
    const rows=Buffer.alloc(100*301,255);
    for(let y=0;y<100;y++) rows[y*301]=0;
    for(let x=0;x<dots;x++) rows.fill(shade,1+x*3,4+x*3);
    return assemble(header(2,8,100,100),chunk('IDAT',deflateSync(rows)),end);
  };
  await expect(engine.assertSignatureImage(png(1,0))).rejects.toMatchObject({code:'invalid_request'});
  await expect(engine.assertSignatureImage(png(100,254))).rejects.toMatchObject({code:'invalid_request'});
  await expect(engine.assertSignatureImage(png(100,0))).resolves.toBeUndefined();
  // The signing page uses a 600 by 180 canvas and a three-pixel pen.
  const rows=Buffer.alloc(180*1801,255);
  for(let y=0;y<180;y++) rows[y*1801]=0;
  for(let y=60;y<63;y++) rows.fill(0,y*1801+301,y*1801+1201);
  await expect(engine.assertSignatureImage(assemble(header(2,8,600,180),chunk('IDAT',deflateSync(rows)),end))).resolves.toBeUndefined();
  for(const name of ['.', '123', '███', 'A█']) expect(()=>engine.assertTypedSignature(name,[])).toThrow(expect.objectContaining({code:'invalid_request'}));
  expect(engine.formatName('A█')).toBe('A[U+2588]');
},15000);

it('names the field when outside the rounding tolerance',()=>{
  const pages=[{widthPt:100,heightPt:100}];
  const placement=(x:number)=>({mode:'fields' as const,fields:[{signer:'one',page:1,type:'signature' as const,x,y:0,width:60,height:20}]});
  expect(()=>engine.assertPlacement(pages,placement(40.009),[])).not.toThrow();
  expect(()=>engine.assertPlacement(pages,placement(40.02),[])).toThrow(expect.objectContaining({code:'field_out_of_bounds',issues:[expect.objectContaining({path:'fields.0'})]}));
});

it('refuses external content streams and reference XObjects',async()=>{
  for(const external of [{F:'external.pdf'},{Type:'XObject',Subtype:'Form',Ref:{F:'external.pdf',Page:0}}]) {
    const pdf=await PDFDocument.create(); const page=pdf.addPage();
    page.node.set(PDFName.of('Contents'),pdf.context.register(pdf.context.flateStream('',external)));
    await expect(engine.inspect(await pdf.save())).rejects.toMatchObject({code:'document_active_content'});
  }
},15000);

it('enforces the displayed page side limit including UserUnit',async()=>{
  const pdf=await PDFDocument.create(); pdf.addPage([5000,100]);
  await expect(engine.inspect(await pdf.save())).resolves.toMatchObject({pages:[{widthPt:5000,heightPt:100}]});
  pdf.getPage(0).setSize(2501,100);
  pdf.getPage(0).node.set(PDFName.of('UserUnit'),PDFNumber.of(2));
  await expect(engine.inspect(await pdf.save())).rejects.toMatchObject({code:'document_page_too_large'});
},15000);

it('shares UTC date and name warnings with signing views',()=>{
  expect(formatDate('2026-01-01T23:00:00-02:00')).toBe('2026-01-02 UTC');
  expect(canPrintName('Cafe\u0301')).toBe(true);
  expect(canPrintName('A█')).toBe(false);
});
