import { expect, it } from 'vitest';
import { deflateSync } from 'node:zlib';
import { PDFDocument, PDFDict, PDFHexString, PDFName, PDFRawStream, PDFString, StandardFonts } from 'pdf-lib';
import { engine } from './fixtures.js';

async function filled(stored: string, visible: string, count=1, operators?:string) {
  const pdf=await PDFDocument.create(),page=pdf.addPage([600,600]);
  const context=pdf.context,font=await pdf.embedFont(StandardFonts.Helvetica);
  const resources=context.register(context.obj({Font:{F:font.ref},ExtGState:{Transparent:{Type:'ExtGState',ca:0,CA:0}}}));
  const appearance=context.register(context.flateStream(operators ?? `BT /F 12 Tf 2 7 Td (${visible}) Tj ET`,{Type:'XObject',Subtype:'Form',BBox:[0,0,100,22],Resources:resources}));
  const fields=[];
  for(let i=0;i<count;i++) {
    const widget=context.register(context.obj({Type:'Annot',Subtype:'Widget',FT:'Tx',T:PDFString.of(`Field${i}`),V:PDFHexString.fromText(stored),Rect:[10,10,110,32],F:4,AP:{N:appearance},P:page.ref}));
    fields.push(widget);page.node.addAnnot(widget);
  }
  pdf.catalog.set(PDFName.of('AcroForm'),context.obj({Fields:fields}));
  return pdf.save({updateFieldAppearances:false});
}

it('does not turn a decimal into a thousands grouping',async()=>{
  await expect(engine.inspect(await filled('1.234','1,234'))).rejects.toMatchObject({code:'document_incomplete_appearance'});
},20000);

it('refuses excessive numbers of fields with an actionable final answer',async()=>{
  await expect(engine.inspect(await filled('Example','Example',2001))).rejects.toMatchObject({code:'document_unreadable',issues:[{path:'document',message:expect.stringContaining('Print')}]});
},20000);

it('refuses very long stored field values before resolving their appearance',async()=>{
  await expect(engine.inspect(await filled('A'.repeat(17000),'A'))).rejects.toMatchObject({code:'document_unreadable',issues:[{path:'document',message:expect.stringContaining('Print')}]});
},20000);

it('rejects text painted with zero opacity',async()=>{
  const result=await engine.inspect(await filled('Example','Example',1,'/Transparent gs BT /F 12 Tf 2 7 Td (Example) Tj ET')).then(()=>null,error=>error.code);
  expect(result).toBe('document_incomplete_appearance');
},20000);

it.each([['18','13'],['01/02/2026','02/01/2026'],['1/02/2026','10/2/2026'],['100.00','1000.0'],['-100','100']])('rejects changed text %s / %s',async(stored,visible)=>{
  const result=await engine.inspect(await filled(stored,visible)).then(()=>null,error=>error.code);
  expect(result).toBe('document_incomplete_appearance');
},20000);

it.each([['−100','-100'],['1234.56','1,234.56'],['1234.56','1.234,56']])('accepts equivalent numeric text %s / %s',async(stored,visible)=>{
  await expect(engine.inspect(await filled(stored,visible))).resolves.toMatchObject({pages:expect.any(Array)});
},20000);

it('compares a filled choice value with its displayed text',async()=>{
  const pdf=await PDFDocument.load(await filled('Example','Other'));
  pdf.getPage(0).node.Annots()!.lookup(0,PDFDict).set(PDFName.of('FT'),PDFName.of('Ch'));
  const result=await engine.inspect(await pdf.save({updateFieldAppearances:false})).then(()=>null,error=>error.code);
  expect(result).toBe('document_incomplete_appearance');
},20000);

it('refuses a value drawn entirely outside its appearance box',async()=>{
  const result=await engine.inspect(await filled('Example','Example',1,'BT /F 12 Tf 200 200 Td (Example) Tj ET')).then(()=>null,error=>error.code);
  expect(result).toBe('document_incomplete_appearance');
},20000);

it('accepts a blank widget with a reader-generated appearance',async()=>{
  const pdf=await PDFDocument.load(await filled('',''));
  pdf.catalog.lookup(PDFName.of('AcroForm'),PDFDict).set(PDFName.of('NeedAppearances'),pdf.context.obj(true));
  await expect(engine.inspect(await pdf.save({updateFieldAppearances:false}))).resolves.toMatchObject({pages:expect.any(Array)});
},20000);

it('refuses a used image whose declared compression does not match its bytes',async()=>{
  const pdf=await PDFDocument.create(),page=pdf.addPage([200,200]),context=pdf.context;
  const image=context.register(context.stream(Uint8Array.of(1,2,3),{Type:'XObject',Subtype:'Image',Width:10,Height:10,BitsPerComponent:8,ColorSpace:'DeviceRGB',Filter:'JPXDecode'}));
  page.node.set(PDFName.of('Resources'),context.obj({XObject:{Image:image}}));
  page.node.set(PDFName.of('Contents'),context.register(context.flateStream('q 10 0 0 10 0 0 cm /Image Do Q')));
  const result=await engine.inspect(await pdf.save()).then(()=>null,error=>error.code);
  expect(result).toBe('document_unreadable');
},20000);

it('also bounds widgets listed only in the form tree',async()=>{
  const pdf=await PDFDocument.load(await filled('Example','Example',2001));
  pdf.getPage(0).node.delete(PDFName.of('Annots'));
  const result=await engine.inspect(await pdf.save({updateFieldAppearances:false})).then(()=>null,error=>error.code);
  expect(result).toBe('document_unreadable');
},20000);

it('accepts a signature widget whose visible placeholder depends on the reader',async()=>{
  const pdf=await PDFDocument.create(),page=pdf.addPage([200,200]),context=pdf.context;
  const ap=context.register(context.flateStream('% blank signature appearance\n',{Type:'XObject',Subtype:'Form',BBox:[0,0,80,20]}));
  const widget=context.register(context.obj({Type:'Annot',Subtype:'Widget',FT:'Sig',T:PDFString.of('Signature'),F:4,Rect:[10,10,90,30],AP:{N:ap},P:page.ref}));
  page.node.addAnnot(widget);pdf.catalog.set(PDFName.of('AcroForm'),context.obj({Fields:[widget]}));
  await expect(engine.inspect(await pdf.save({updateFieldAppearances:false}))).resolves.toMatchObject({pages:expect.any(Array)});
},20000);

it('does not repeatedly expand the same large shared appearance',async()=>{
  const picture=`%${' '.repeat(100000)}\nBT /F 12 Tf 2 7 Td (Example) Tj ET`;
  const result=await engine.inspect(await filled('Example','Example',700,picture)).then(()=>null,error=>error.code);
  expect(result).toBeNull();
},20000);

it('refuses a cleared choice field retaining visible text',async()=>{
  const pdf=await PDFDocument.load(await filled('','Other'));
  pdf.getPage(0).node.Annots()!.lookup(0,PDFDict).set(PDFName.of('FT'),PDFName.of('Ch'));
  const result=await engine.inspect(await pdf.save({updateFieldAppearances:false})).then(()=>null,error=>error.code);
  expect(result).toBe('document_incomplete_appearance');
},20000);

it('compares a choice export value to its displayed label',async()=>{
  const pdf=await PDFDocument.load(await filled('Export','Label'));
  const widget=pdf.getPage(0).node.Annots()!.lookup(0,PDFDict);
  widget.set(PDFName.of('FT'),PDFName.of('Ch'));
  widget.set(PDFName.of('Ff'),pdf.context.obj(131072));
  widget.set(PDFName.of('Opt'),pdf.context.obj([[PDFString.of('Export'),PDFString.of('Label')]]));
  await expect(engine.inspect(await pdf.save({updateFieldAppearances:false}))).resolves.toMatchObject({pages:expect.any(Array)});
},20000);

it('bounds large resources copied into the appearance checker',async()=>{
  const pdf=await PDFDocument.load(await filled('Example','Example')),context=pdf.context;
  const widget=pdf.getPage(0).node.Annots()!.lookup(0,PDFDict);
  const picture=widget.lookup(PDFName.of('AP'),PDFDict).lookup(PDFName.of('N'));
  if (!(picture instanceof PDFRawStream)) throw new Error('Missing appearance stream');
  const image=context.register(context.stream(new Uint8Array(9*1024*1024),{Type:'XObject',Subtype:'Image',Width:3072,Height:3072,ColorSpace:'DeviceGray',BitsPerComponent:8}));
  const resources=picture.dict.lookup(PDFName.of('Resources'),PDFDict);
  resources.set(PDFName.of('XObject'),context.obj({Unused:image}));
  const result=await engine.inspect(await pdf.save({updateFieldAppearances:false})).then(()=>null,error=>({code:error.code,issues:error.issues}));
  expect(result).toMatchObject({code:'document_unreadable',issues:[{path:'document',message:expect.stringContaining('Print')}]});
},20000);

it('preserves balanced page drawing as page content',async()=>{
  const pdf=await PDFDocument.create(),page=pdf.addPage([420.945,595.276]),context=pdf.context;
  page.node.set(PDFName.of('Group'),context.obj({S:'Transparency',CS:'DeviceRGB'}));
  page.node.set(PDFName.of('Contents'),context.register(context.flateStream('q\n% the Q here is only a comment\n0.3 0.2 0.1 rg 10.5 20.2 40.8 30.5 re f\nQ')));
  const {presented}=await engine.inspect(await pdf.save());
  const clean=await PDFDocument.load(presented);
  const xobjects=clean.getPage(0).node.Resources()?.lookup(PDFName.of('XObject'));
  expect(xobjects instanceof PDFDict?xobjects.keys().length:0).toBe(0);
},20000);

it('refuses a damaged object header that disagrees with the cross-reference table',async()=>{
  const pdf=await PDFDocument.create();pdf.addPage([200,200]);
  const ref=pdf.context.register(PDFString.of('Unused metadata'));
  const original=Buffer.from(await pdf.save({useObjectStreams:false}));
  const header=Buffer.from(`${ref.objectNumber} 0 obj`),offset=original.indexOf(header);
  expect(offset).toBeGreaterThanOrEqual(0);
  expect(ref.objectNumber).toBeLessThan(9);
  original[offset]=57;
  const result=await engine.inspect(original).then(()=>null,error=>error.code);
  expect(result).toBe('document_unreadable');
},20000);

it('refuses compressed page drawing with a damaged checksum',async()=>{
  const pdf=await PDFDocument.create(),page=pdf.addPage([200,200]);
  const compressed=deflateSync('q 0 0 20 20 re f Q');
  compressed[compressed.length-1]!^=1;
  const stream=pdf.context.register(pdf.context.stream(compressed,{Filter:'FlateDecode'}));
  page.node.set(PDFName.of('Contents'),stream);
  const result=await engine.inspect(await pdf.save()).then(()=>null,error=>error.code);
  expect(result).toBe('document_unreadable');
},20000);

it('refuses a declared drawing length that disagrees with the recovered stream',async()=>{
  const pdf=await PDFDocument.create(),page=pdf.addPage([200,200]),drawing='q 0 0 20 20 re f Q';
  const stream=pdf.context.register(pdf.context.stream(Buffer.from(drawing)));
  page.node.set(PDFName.of('Contents'),stream);
  const original=Buffer.from(await pdf.save({useObjectStreams:false}));
  const length=Buffer.from(`/Length ${drawing.length}`),offset=original.indexOf(length);
  expect(offset).toBeGreaterThanOrEqual(0);
  original.write('99',offset+'/Length '.length,2,'latin1');
  const result=await engine.inspect(original).then(()=>null,error=>error.code);
  expect(result).toBe('document_unreadable');
},20000);

it('refuses an unpaired accounting parenthesis',async()=>{
  const result=await engine.inspect(await filled('100','',1,'BT /F 12 Tf 2 7 Td (100\\)) Tj ET')).then(()=>null,error=>error.code);
  expect(result).toBe('document_incomplete_appearance');
},20000);

it('accepts paired accounting parentheses for a negative value',async()=>{
  await expect(engine.inspect(await filled('-100','',1,'BT /F 12 Tf 2 7 Td (\\(100\\)) Tj ET'))).resolves.toMatchObject({pages:expect.any(Array)});
},20000);

it('refuses an orphan widget if its stored appearance contains text that would be lost',async()=>{
  const pdf=await PDFDocument.load(await filled('','Stored text'));
  const page=pdf.getPage(0),widget=page.node.Annots()!.lookup(0,PDFDict);
  widget.delete(PDFName.of('P'));page.node.delete(PDFName.of('Annots'));
  await expect(engine.inspect(await pdf.save({updateFieldAppearances:false}))).rejects.toMatchObject({code:'document_incomplete_appearance'});
},20000);

it('refuses a page drawing that names a missing font resource',async()=>{
  const pdf=await PDFDocument.create(),page=pdf.addPage([200,200]);
  page.drawText('Ordinary text');
  const fonts=page.node.Resources()!.lookup(PDFName.of('Font'),PDFDict);
  for(const key of fonts.keys())fonts.delete(key);
  await expect(engine.inspect(await pdf.save())).rejects.toMatchObject({code:'document_unreadable'});
},20000);

it('refuses a used page font resource that is not a font dictionary',async()=>{
  const pdf=await PDFDocument.create(),page=pdf.addPage([200,200]);
  page.drawText('Ordinary text');
  const fonts=page.node.Resources()!.lookup(PDFName.of('Font'),PDFDict);
  for(const key of fonts.keys())fonts.set(key,pdf.context.obj(4));
  await expect(engine.inspect(await pdf.save())).rejects.toMatchObject({code:'document_unreadable'});
},20000);

it('refuses a page drawing object with a damaged end marker',async()=>{
  const pdf=await PDFDocument.create(),page=pdf.addPage([200,200]);
  const ref=pdf.context.register(pdf.context.flateStream('q 0 0 20 20 re f Q'));
  page.node.set(PDFName.of('Contents'),ref);
  const original=Buffer.from(await pdf.save({useObjectStreams:false}));
  const offset=original.indexOf(Buffer.from(`${ref.objectNumber} 0 obj`));
  const end=original.indexOf('endobj',offset);
  expect(end).toBeGreaterThan(offset);
  original[end+5]=120;
  await expect(engine.inspect(original)).rejects.toMatchObject({code:'document_unreadable'});
},20000);

it('accepts drawing that sets an unused font without displaying text',async()=>{
  const pdf=await PDFDocument.create(),page=pdf.addPage([200,200]);
  page.node.set(PDFName.of('Contents'),pdf.context.register(pdf.context.flateStream('BT /Unused 12 Tf () Tj ET')));
  await expect(engine.inspect(await pdf.save())).resolves.toMatchObject({pages:expect.any(Array)});
},20000);

it('refuses a drawing resource reference with a missing token separator',async()=>{
  const pdf=await PDFDocument.create(),page=pdf.addPage([200,200]);
  const font=await pdf.embedFont(StandardFonts.Helvetica);page.drawText('Ordinary text',{font});
  const bytes=Buffer.from(await pdf.save({useObjectStreams:false}));
  const reference=Buffer.from(`${font.ref.objectNumber} 0 R`),offset=bytes.indexOf(reference);
  expect(offset).toBeGreaterThanOrEqual(0);
  bytes[offset+reference.length-2]=48;
  await expect(engine.inspect(bytes)).rejects.toMatchObject({code:'document_unreadable'});
},20000);

it('refuses an overlong offset in a classic cross-reference entry',async()=>{
  const pdf=await PDFDocument.create();pdf.addPage([200,200]);
  const original=Buffer.from(await pdf.save({useObjectStreams:false})).toString('latin1');
  const damaged=original.replace('0000000000 65535 f','0000000000000000000 65535 f');
  expect(damaged).not.toBe(original);
  await expect(engine.inspect(Buffer.from(damaged,'latin1'))).rejects.toMatchObject({code:'document_unreadable'});
},20000);

it.each([true,false])('refuses a file whose cross-reference has no root key (object streams: %s)',async(useObjectStreams)=>{
  const pdf=await PDFDocument.create();pdf.addPage([200,200]);
  const bytes=Buffer.from(await pdf.save({useObjectStreams})),offset=bytes.lastIndexOf('/Root ');
  expect(offset).toBeGreaterThan(0);
  bytes[offset+3]=127;
  await expect(engine.inspect(bytes)).rejects.toMatchObject({code:'document_unreadable'});
},20000);

it('refuses compressed page drawing with a damaged filter key',async()=>{
  const pdf=await PDFDocument.create(),page=pdf.addPage([200,200]);
  page.drawText('Ordinary text');
  const bytes=Buffer.from(await pdf.save({useObjectStreams:false})),offset=bytes.indexOf('/Filter /FlateDecode');
  expect(offset).toBeGreaterThan(0);
  bytes[offset+6]=242;
  await expect(engine.inspect(bytes)).rejects.toMatchObject({code:'document_unreadable'});
},20000);

it.each(['BaseFont','Subtype'])('refuses a used font whose %s entry is missing',async key=>{
  const pdf=await PDFDocument.create(),page=pdf.addPage([200,200]);
  const font=await pdf.embedFont(StandardFonts.Helvetica);page.drawText('Ordinary text',{font});
  await pdf.flush();
  pdf.context.lookup(font.ref,PDFDict).delete(PDFName.of(key));
  await expect(engine.inspect(await pdf.save({useObjectStreams:false}))).rejects.toMatchObject({code:'document_unreadable'});
},20000);

it('refuses an indirect object joined to a damaged leading separator',async()=>{
  const pdf=await PDFDocument.create();pdf.addPage([200,200]);
  const bytes=Buffer.from(await pdf.save({useObjectStreams:false}));
  const first=/\d+ 0 obj/.exec(bytes.toString('latin1'));
  expect(first?.index).toBeGreaterThan(0);
  bytes[first!.index-1]=42;
  await expect(engine.inspect(bytes)).rejects.toMatchObject({code:'document_unreadable'});
},20000);

it('refuses a page tree with its declared page count missing',async()=>{
  const pdf=await PDFDocument.create();pdf.addPage([200,200]);
  pdf.catalog.lookup(PDFName.of('Pages'),PDFDict).delete(PDFName.of('Count'));
  await expect(engine.inspect(await pdf.save({useObjectStreams:false}))).rejects.toMatchObject({code:'document_unreadable'});
},20000);
