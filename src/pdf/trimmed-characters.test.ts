import { expect, it } from 'vitest';
import { PDFDocument, PDFName, PDFString, StandardFonts } from 'pdf-lib';
import { engine } from './fixtures.js';

type Font='Helvetica'|'TimesRoman'|'Courier'|'TimesRomanItalic';
const fonts=['Helvetica','TimesRoman','Courier'] as const, incomplete={code:'document_incomplete_appearance'};
// Draw a filled field in a box that ends the given share of the type size below the line of writing.
async function field(extra:Record<string,unknown>,operators:string,box:number[],font:Font) {
  const pdf=await PDFDocument.create(),page=pdf.addPage(),embedded=await pdf.embedFont(StandardFonts[font]);
  const ap=pdf.context.register(pdf.context.flateStream(operators,{Type:'XObject',Subtype:'Form',BBox:box,Resources:{Font:{F:embedded.ref}}} as never));
  const widget=pdf.context.register(pdf.context.obj({Type:'Annot',Subtype:'Widget',T:PDFString.of('Field'),
    Rect:[20,20,20+box[2]!-box[0]!,20+box[3]!-box[1]!],AP:{N:ap},P:page.ref,...extra} as never));
  page.node.addAnnot(widget);pdf.catalog.set(PDFName.of('AcroForm'),pdf.context.obj({Fields:[widget]}));
  return engine.inspect(await pdf.save({updateFieldAppearances:false}));
}
const octal=(text:string)=>[...text].map(char=>'\\'+char.charCodeAt(0).toString(8).padStart(3,'0')).join('');
const text=(value:string,below:number,font:Font)=>
  field({FT:'Tx',V:PDFString.of(octal(value))},`BT /F 20 Tf 4 30 Td (${octal(value)}) Tj ET`,[0,30-below*20,400,60],font);
const row=(value:string,below:number,other='Other')=>
  field({FT:'Ch',V:PDFString.of(octal(value)),Opt:[PDFString.of(other),PDFString.of(octal(value))]},
    `.6 .75 .85 rg 0 0 120 27 re f 0 g BT /F 20 Tf 1 0 0 1 4 34 Tm (${other}) Tj 1 0 0 1 4 10 Tm (${octal(value)}) Tj ET`,[0,10-below*20,120,60],'Helvetica');

it.each(fonts)('accepts brackets and the tails of small letters trimmed a little, %s',async font=>{
  for(const value of ['(0161) 496 0000','Happy jug, quay','me@example.com'])await expect(text(value,.1,font),value).resolves.toMatchObject({pages:expect.any(Array)});
  for(const value of ['(0161) 496 0000','Happy jug'])await expect(text(value,.03,font),value).rejects.toMatchObject(incomplete);
});
it.each(fonts)('refuses a character that reads as another one without its tail, %s',async font=>{
  for(const value of ['Q12','1,500','façade','a_b'])await expect(text(value,.05,font),value).rejects.toMatchObject(incomplete);
  await expect(text('[5]',.02,font)).rejects.toMatchObject(incomplete);
  for(const value of ['Q12','1,500','façade','[5]','a_b'])await expect(text(value,.24,font),value).resolves.toMatchObject({pages:expect.any(Array)});
});
it('judges the last line of a list in the same way',async()=>{
  for(const value of ['Grey','(2)'])await expect(row(value,0.01),value).resolves.toMatchObject({pages:expect.any(Array)});
  for(const value of ['Q12','1,500','façade'])await expect(row(value,0.01),value).rejects.toMatchObject(incomplete);
  for(const value of ['Q12','1,500'])await expect(row(value,.24),value).resolves.toMatchObject({pages:expect.any(Array)});
});
it('refuses a trimmed line of a list that could be another option',async()=>{
  for(const [value,other] of [['Option j','Option i'],['Row y','Row v'],['Part q','Part a'],['bog','boo'],['day','dau']] as const) {
    await expect(row(value,.01,other),value).rejects.toMatchObject(incomplete);
    await expect(row(value,.01,'Option k'),value).resolves.toMatchObject({pages:expect.any(Array)});
    await expect(row(value,.24,other),value).resolves.toMatchObject({pages:expect.any(Array)});
  }
});
it('does not take the body of a letter drawn with a negative size for its tail',async()=>{
  const draw=(top:number)=>field({FT:'Ch',V:PDFString.of('yyy'),Opt:[PDFString.of('yyy'),PDFString.of('Other')]},
    '.6 .75 .85 rg 0 28 120 32 re f 0 g BT /F -20 Tf -1 0 0 -1 4 34 Tm (yyy) Tj -1 0 0 -1 4 10 Tm (Other) Tj ET',[0,0,120,top],'Helvetica');
  await expect(draw(41)).rejects.toMatchObject(incomplete);
  await expect(draw(60)).resolves.toMatchObject({pages:expect.any(Array)});
});
it('accepts the trimmed tail of an italic f',async()=>expect(text('office',.1,'TimesRomanItalic')).resolves.toMatchObject({pages:expect.any(Array)}));
