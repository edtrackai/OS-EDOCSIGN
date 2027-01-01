import { expect, it } from 'vitest';
import { PDFDocument, PDFName, PDFBool, PDFString, PDFDict } from 'pdf-lib';
import { engine } from './fixtures.js';

const n = PDFName.of;
async function form(value: string, picture: boolean) {
  const pdf=await PDFDocument.create(), page=pdf.addPage([200,200]);
  const widget=pdf.context.obj({Type:'Annot',Subtype:'Widget',FT:'Tx',T:PDFString.of('Field'),V:PDFString.of(value),Rect:[10,10,90,30],P:page.ref});
  if(picture) widget.set(n('AP'),pdf.context.obj({N:pdf.context.register(pdf.context.flateStream('0 0 80 20 re f',{Type:'XObject',Subtype:'Form',BBox:[0,0,80,20]}))}));
  const ref=pdf.context.register(widget);
  page.node.set(n('Annots'),pdf.context.obj([ref]));
  pdf.catalog.set(n('AcroForm'),pdf.context.obj({NeedAppearances:PDFBool.True,Fields:[ref]}));
  return pdf;
}
it.each([false,true])('refuses NeedAppearances with a value, picture=%s',async picture=>{
  const pdf=await form('Some value',picture);
  await expect(engine.inspect(await pdf.save({updateFieldAppearances:false}))).rejects.toMatchObject({code:'document_incomplete_appearance'});
}, 20000);
it('removes a form with no values even when NeedAppearances is true',async()=>{
  const pdf=await form('',false);
  const {presented}=await engine.inspect(await pdf.save({updateFieldAppearances:false}));
  const clean=await PDFDocument.load(presented);
  expect(clean.catalog.has(n('AcroForm'))).toBe(false);
  expect(clean.getPage(0).node.Annots()?.size()).toBe(0);
}, 20000);
it('refuses a value without a stored appearance even when NeedAppearances is false',async()=>{
  const pdf=await form('Some value',false);
  const acro=pdf.getForm().acroForm.dict;
  acro.delete(n('NeedAppearances'));
  await expect(engine.inspect(await pdf.save({updateFieldAppearances:false}))).rejects.toMatchObject({code:'document_incomplete_appearance'});
}, 20000);

it('refuses a populated field with a blank appearance stream',async()=>{
  const pdf=await form('Some value',false);
  const acro=pdf.getForm().acroForm.dict;
  acro.delete(n('NeedAppearances'));
  const widget=pdf.getPage(0).node.Annots()!.lookup(0,PDFDict);
  widget.set(n('AP'),pdf.context.obj({N:pdf.context.register(pdf.context.flateStream('q Q',{Type:'XObject',Subtype:'Form',BBox:[0,0,80,20]}))}));
  await expect(engine.inspect(await pdf.save({updateFieldAppearances:false}))).rejects.toMatchObject({code:'document_incomplete_appearance'});
},20000);
