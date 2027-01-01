import { expect, it } from 'vitest';
import { PDFDocument, PDFDict, PDFName, PDFString, PDFHexString, PDFArray, PDFRawStream, decodePDFRawStream, StandardFonts, type PDFObject } from 'pdf-lib';
import { engine } from './fixtures.js';

const n = PDFName.of;
async function document(fieldType: string, value?: PDFObject, defaultValue?: PDFObject, appearance?: string) {
  const pdf = await PDFDocument.create(), page = pdf.addPage([200,200]);
  const widget = pdf.context.obj({
    Type:'Annot', Subtype:'Widget', FT:fieldType, T:PDFString.of('Field'),
    Rect:[10,10,90,30], P:page.ref,
  });
  if(value!==undefined)widget.set(n('V'),value);
  if(fieldType==='Ch')widget.set(n('Ff'),pdf.context.obj(131072));
  if(defaultValue!==undefined)widget.set(n('DV'),defaultValue);
  widget.set(n('MK'),pdf.context.obj({BC:[0,0,0],BG:[1,1,1]}));
  if(appearance!==undefined){
    const font=await pdf.embedFont(StandardFonts.Helvetica);
    const stream=pdf.context.register(pdf.context.flateStream(appearance,{Type:'XObject',Subtype:'Form',BBox:[0,0,80,20],Resources:{Font:{F:font.ref}}}));
    widget.set(n('AP'),pdf.context.obj({N:stream}));
  }
  const field=pdf.context.register(widget);
  page.node.addAnnot(field);
  pdf.catalog.set(n('AcroForm'),pdf.context.obj({NeedAppearances:true,Fields:[field]}));
  return pdf.save({updateFieldAppearances:false});
}

it.each(['Tx','Ch'])('removes empty %s fields without an appearance', async type => {
  for (const value of [PDFString.of(''),PDFString.of(' \t\n '),PDFHexString.fromText('\u00a0\u2003')]) {
    const {presented} = await engine.inspect(await document(type,value));
    const clean = await PDFDocument.load(presented);
    expect(clean.catalog.has(n('AcroForm'))).toBe(false);
    expect(clean.getPage(0).node.Annots()?.size()).toBe(0);
    expect(clean.context.enumerateIndirectObjects().some(([,object])=>String(object).includes('/FT /'+type))).toBe(false);
  }
}, 20000);

it.each(['Tx','Ch'])('refuses nonempty %s values without an appearance', async type => {
  for (const value of [...(type==='Ch'?[n('Off')]:[]),n('Other'),PDFString.of('Off'),PDFString.of(' text '),PDFHexString.fromText('text'),PDFHexString.fromText('Off')]) {
    await expect(engine.inspect(await document(type,value))).rejects.toMatchObject({code:'document_incomplete_appearance'});
  }
}, 20000);

it.each(['Tx','Ch','Sig','Btn'])('accepts an unset %s with a stored border and background', async type => {
  await expect(engine.inspect(await document(type,undefined,undefined,'1 g 0 0 80 20 re f 0 G 0 0 80 20 re S'))).resolves.toMatchObject({pages:expect.any(Array)});
},20000);

it('accepts an unsigned signature field without a stored appearance',async()=>{
  await expect(engine.inspect(await document('Sig'))).resolves.toMatchObject({pages:expect.any(Array)});
},20000);

it.each(['Tx','Ch'])('refuses a visible default %s value without an appearance',async type=>{
  await expect(engine.inspect(await document(type,undefined,PDFString.of('Default')))).rejects.toMatchObject({code:'document_incomplete_appearance'});
},20000);

it('accepts a cleared text field even if an unused default exists',async()=>{
  await expect(engine.inspect(await document('Tx',PDFString.of(''),PDFString.of('Default')))).resolves.toMatchObject({pages:expect.any(Array)});
},20000);

it('refuses an explicitly empty field with stale stored text',async()=>{
  await expect(engine.inspect(await document('Tx',PDFString.of(''),undefined,'BT /F 12 Tf 2 5 Td (Stale) Tj ET'))).rejects.toMatchObject({code:'document_incomplete_appearance'});
},20000);

it('preserves an explicitly stored background and border without an appearance',async()=>{
  const {presented}=await engine.inspect(await document('Tx'));
  const pdf=await PDFDocument.load(presented);
  const contents=pdf.getPage(0).node.Contents();
  const streams=contents instanceof PDFArray?contents.asArray().map(ref=>pdf.context.lookup(ref)): [contents];
  const drawing=streams.filter((stream):stream is PDFRawStream=>stream instanceof PDFRawStream).map(stream=>Buffer.from(decodePDFRawStream(stream).decode()).toString('latin1')).join(' ');
  expect(drawing).toContain('1 1 1 rg');
  expect(drawing).toContain('0 0 0 RG');
},20000);

it('accepts a matching stored appearance of a default text value',async()=>{
  await expect(engine.inspect(await document('Tx',undefined,PDFString.of('Default'),'BT /F 12 Tf 2 5 Td (Default) Tj ET'))).resolves.toMatchObject({pages:expect.any(Array)});
},20000);

it('accepts a signature field with an explicitly empty value',async()=>{
  await expect(engine.inspect(await document('Sig',PDFString.of('')))).resolves.toMatchObject({pages:expect.any(Array)});
},20000);

it('preserves an unchecked stored appearance even when the widget has no state',async()=>{
  const pdf=await PDFDocument.load(await document('Btn',n('Off'),undefined,'1 0 0 rg 0 0 80 20 re f'));
  const widget=pdf.getPage(0).node.Annots()!.lookup(0,PDFDict);
  const ap=widget.lookup(n('AP'),PDFDict),picture=ap.get(n('N'))!;
  ap.set(n('N'),pdf.context.obj({Off:picture}));
  const {presented}=await engine.inspect(await pdf.save({updateFieldAppearances:false}));
  const clean=await PDFDocument.load(presented);
  expect(clean.getPage(0).node.Resources()?.lookup(n('XObject'),PDFDict).keys().length).toBeGreaterThan(0);
},20000);

async function indexedChoice(appearance?:string) {
  const pdf=await PDFDocument.load(await document('Ch',undefined,undefined,appearance));
  const widget=pdf.getPage(0).node.Annots()!.lookup(0,PDFDict);
  widget.set(n('Opt'),pdf.context.obj([PDFString.of('Chosen')]));
  widget.set(n('I'),pdf.context.obj([0]));
  return pdf.save({updateFieldAppearances:false});
}

it('refuses a chosen list item without a stored appearance',async()=>{
  await expect(engine.inspect(await indexedChoice())).rejects.toMatchObject({code:'document_incomplete_appearance'});
},20000);

it('refuses a stored appearance that disagrees with a chosen list item',async()=>{
  await expect(engine.inspect(await indexedChoice('BT /F 12 Tf 2 5 Td (Other) Tj ET'))).rejects.toMatchObject({code:'document_incomplete_appearance'});
},20000);

it('accepts the stored appearance of a chosen list item',async()=>{
  await expect(engine.inspect(await indexedChoice('BT /F 12 Tf 2 5 Td (Chosen) Tj ET'))).resolves.toMatchObject({pages:expect.any(Array)});
},20000);

// Both real agreements use nine unfilled text widgets whose V is the name
// /Off and whose AP and DV are absent. The neighboring buttons also use /Off.
it('accepts the empty text widgets in both agreement forms',async()=>{
  const pdf=await PDFDocument.create(),fields=[];
  let index=0;
  for(const count of [6,1,1,1]){
    const page=pdf.addPage([200,300]);
    for(let i=0;i<count;i++){
      const field=pdf.context.register(pdf.context.obj({Type:'Annot',Subtype:'Widget',FT:'Tx',T:PDFString.of(`Text${index++}`),V:'Off',Rect:[10,10+i*25,90,30+i*25],P:page.ref,F:4}));
      fields.push(field);page.node.addAnnot(field);
    }
    const checkbox=pdf.context.register(pdf.context.obj({Type:'Annot',Subtype:'Widget',FT:'Btn',T:PDFString.of(`Check${index}`),V:'Off',AS:'Off',Rect:[100,10,120,30],P:page.ref,F:4}));
    fields.push(checkbox);page.node.addAnnot(checkbox);
  }
  pdf.catalog.set(n('AcroForm'),pdf.context.obj({Fields:fields,NeedAppearances:true}));
  const {presented}=await engine.inspect(await pdf.save({updateFieldAppearances:false}));
  const clean=await PDFDocument.load(presented);
  expect(clean.catalog.has(n('AcroForm'))).toBe(false);
  expect(clean.getPages().every(page=>page.node.Annots()?.size()===0)).toBe(true);
},20000);

it('refuses a text name Off with stored appearance text',async()=>{
  await expect(engine.inspect(await document('Tx',n('Off'),undefined,'BT /F 12 Tf 2 5 Td (Off) Tj ET'))).rejects.toMatchObject({code:'document_incomplete_appearance'});
},20000);

it.each(['Tx','Ch'])('accepts the actual string Off with a matching %s appearance',async(type)=>{
  await expect(engine.inspect(await document(type,PDFString.of('Off'),undefined,'BT /F 12 Tf 2 5 Td (Off) Tj ET'))).resolves.toMatchObject({pages:expect.any(Array)});
},20000);
