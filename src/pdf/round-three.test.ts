import { expect, it } from 'vitest';
import { readFile } from 'node:fs/promises';
import { PDFDocument, PDFHexString } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { deflateSync } from 'node:zlib';
import { engine } from './fixtures.js';
import { assemble, header, chunk, end } from './png-fixtures.js';

it.each(['linearised-incremental.pdf','linearised-stream-incremental.pdf'])('accepts a qpdf linearised document incrementally edited by MuPDF: %s',async(file)=>{
  const bytes=await readFile(new URL(`./__tests__/${file}`,import.meta.url));
  await expect(engine.inspect(bytes)).resolves.toMatchObject({pages:[{widthPt:200,heightPt:200}]});
},15000);

async function filled(stored:string, visible:string, subset=false){
  const pdf=await PDFDocument.create();const page=pdf.addPage();const field=pdf.getForm().createTextField('Amount');
  field.addToPage(page,{x:10,y:10,width:150,height:30});field.setText(visible);
  if(subset){pdf.registerFontkit(fontkit);const font=await pdf.embedFont(await readFile(new URL('./DejaVuSans.ttf',import.meta.url)),{subset:true});field.updateAppearances(font);}
  else pdf.getForm().updateFieldAppearances();
  field.acroField.setValue(PDFHexString.fromText(stored));
  return pdf.save({updateFieldAppearances:false});
}
it('refuses a stale form picture and accepts a matching embedded subset font',async()=>{
  await expect(engine.inspect(await filled('900','100'))).rejects.toMatchObject({code:'document_incomplete_appearance'});
  await expect(engine.inspect(await filled('','100'))).rejects.toMatchObject({code:'document_incomplete_appearance'});
  await expect(engine.inspect(await filled('1000','1,000'))).resolves.toMatchObject({pages:expect.any(Array)});
  await expect(engine.inspect(await filled('1000','£1,000'))).resolves.toMatchObject({pages:expect.any(Array)});
  await expect(engine.inspect(await filled('100%','100'))).rejects.toMatchObject({code:'document_incomplete_appearance'});
  await expect(engine.inspect(await filled('1.00','100'))).rejects.toMatchObject({code:'document_incomplete_appearance'});
  await expect(engine.inspect(await filled('01/02/2026','01-02-2026'))).resolves.toMatchObject({pages:expect.any(Array)});
  await expect(engine.inspect(await filled('01/03/2026','01-02-2026'))).rejects.toMatchObject({code:'document_incomplete_appearance'});
  await expect(engine.inspect(await filled('Example','Example',true))).resolves.toMatchObject({pages:expect.any(Array)});
},20000);

it('accepts a clear short letter with both three-pixel and one-pixel strokes',async()=>{
  const drawing=(length:number,pen:number,shade:number)=>{
    const rows=Buffer.alloc(180*1801,255);
    for(let y=0;y<180;y++) rows[y*1801]=0;
    for(let y=40;y<40+length;y++) rows.fill(shade,y*1801+301,y*1801+301+pen*3);
    return assemble(header(2,8,600,180),chunk('IDAT',deflateSync(rows)),end);
  };
  for(const pen of [1,3]) await expect(engine.assertSignatureImage(drawing(60,pen,0))).resolves.toBeUndefined();
  for(const png of [drawing(1,3,0),drawing(8,3,0),drawing(60,3,254)]) await expect(engine.assertSignatureImage(png)).rejects.toMatchObject({code:'invalid_request'});
},20000);

it('refuses unprintably long names and typed marks with useful issues',()=>{
  expect(()=>engine.assertTypedSignature('A'.repeat(200),[{width:60,height:18}])).toThrow(expect.objectContaining({code:'invalid_request',issues:expect.any(Array)}));
  expect(()=>engine.assertTypedSignature('█',[])).toThrow(expect.objectContaining({code:'invalid_request',issues:expect.any(Array)}));
  expect(()=>engine.assertPlacement([{widthPt:300,heightPt:300}],{mode:'signature_page'},[{key:'one',name:'中'.repeat(200)}])).toThrow(expect.objectContaining({code:'invalid_request',issues:expect.any(Array)}));
});
