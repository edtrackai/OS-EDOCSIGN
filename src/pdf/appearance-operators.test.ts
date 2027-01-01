import { expect, it } from 'vitest';
import { PDFDocument, PDFName, PDFString, StandardFonts } from 'pdf-lib';
import { engine } from './fixtures.js';

const n = PDFName.of;
async function filled(type: string, operators: string, nested?: string) {
  const pdf=await PDFDocument.create(),page=pdf.addPage();
  const font=await pdf.embedFont(StandardFonts.Helvetica);
  const resources=pdf.context.obj({Font:{F:font.ref}});
  if(nested!==undefined) {
    const form=pdf.context.register(pdf.context.flateStream(nested,{Type:'XObject',Subtype:'Form',BBox:[0,0,80,20],Resources:resources}));
    const outer=pdf.context.obj({Font:{F:font.ref},XObject:{Nested:form}});
    page.node.set(n('Resources'),outer);
  }
  const ap=pdf.context.register(pdf.context.flateStream(operators,{Type:'XObject',Subtype:'Form',BBox:[0,0,80,20],Resources:page.node.Resources()!.has(n('XObject'))?page.node.Resources():resources}));
  const field=pdf.context.register(pdf.context.obj({Type:'Annot',Subtype:'Widget',FT:type,T:PDFString.of('Field'),V:PDFString.of('Example'),...(type==='Ch'?{Ff:131072,Opt:[PDFString.of('Example')]}:{}),Rect:[10,10,90,30],AP:{N:ap},P:page.ref}));
  page.node.addAnnot(field);
  pdf.catalog.set(n('AcroForm'),pdf.context.obj({Fields:[field]}));
  return pdf.save({updateFieldAppearances:false});
}
it.each([
  ['/Tx BMC EMC',undefined],
  ['% (Example) Tj /Nested Do\n /Tx BMC (Tj TJ Do) /Span DP EMC',undefined],
  ['/Tx BMC /Nested Do EMC','/Tx BMC EMC'],
  ['BT /F 12 Tf () Tj [] TJ ET',undefined],
  ['BT /F 12 Tf (   ) Tj [( ) 2 ( )] TJ ET',undefined],
  ['BT /F 12 Tf 3 Tr (Example) Tj ET',undefined],
  ['BT /F 12 Tf 7 Tr (Example) Tj ET',undefined],
  ['BT /F 12 Tf 3 Tr ET /Nested Do','BT /F 12 Tf (Example) Tj ET'],
])('refuses filled text with an appearance that shows nothing, %s',async (ops,nested)=>{
  await expect(engine.inspect(await filled('Tx',ops,nested))).rejects.toMatchObject({code:'document_incomplete_appearance'});
},20000);

it.each([
  ['BT /F 12 Tf 2 5 Td (Example) Tj ET',undefined],
  ['BT /F 12 Tf 2 5 Td [(Example)] TJ ET',undefined],
  ["BT /F 12 Tf 2 5 Td (Example) ' ET",undefined],
  ['BT /F 12 Tf 2 5 Td 0 0 (Example) " ET',undefined],
  ['/Nested Do','BT /F 12 Tf 2 5 Td (Example) Tj ET'],
])('accepts a choice field showing text, %s',async (ops,nested)=>{
  await expect(engine.inspect(await filled('Ch',ops,nested))).resolves.toMatchObject({pages:expect.any(Array)});
},20000);
