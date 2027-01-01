import { expect, it } from 'vitest';
import { PDFDocument, PDFName, PDFString, degrees, rgb } from 'pdf-lib';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { engine } from './fixtures.js';
const n=PDFName.of;
const standardFontDataUrl=join(dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json')),'standard_fonts')+'/';

async function pixels(bytes: Uint8Array) {
  const loading=getDocument({data:new Uint8Array(bytes),standardFontDataUrl});
  try {
    const doc=await loading.promise, page=await doc.getPage(1), viewport=page.getViewport({scale:1});
    const factory=doc.canvasFactory as {create(width:number,height:number):{canvas:NonNullable<Parameters<typeof page.render>[0]['canvas']>,context:NonNullable<Parameters<typeof page.render>[0]['canvasContext']>}};
    const {canvas,context}=factory.create(viewport.width,viewport.height);
    await page.render({canvas,canvasContext:context,viewport}).promise;
    return Buffer.from(context.getImageData(0,0,viewport.width,viewport.height).data);
  } finally {await loading.destroy();}
}

it.each([0,90])('flattens text, checked box and stamp on a cropped page rotated %s',async angle=>{
  const pdf=await PDFDocument.create(),page=pdf.addPage([200,250]);
  page.setCropBox(5,8,180,220);page.setRotation(degrees(angle));
  page.drawRectangle({x:10,y:20,width:120,height:100,color:rgb(1,1,0)});
  const form=pdf.getForm(),text=form.createTextField('Text'),checkbox=form.createCheckBox('Check');
  text.setText('Example');text.addToPage(page,{x:20,y:30,width:80,height:20,borderWidth:0});
  checkbox.addToPage(page,{x:20,y:55,width:20,height:20,borderWidth:0});checkbox.check();
  const ap=pdf.context.register(pdf.context.flateStream('/GS gs 0 0 1 rg 0 0 20 10 re f',{Type:'XObject',Subtype:'Form',BBox:[0,0,20,10],Matrix:[0,1,-1,0,10,0],Resources:{ExtGState:{GS:{Type:'ExtGState',ca:0.5,BM:'Multiply'}}}}));
  page.node.addAnnot(pdf.context.register(pdf.context.obj({Type:'Annot',Subtype:'Stamp',Rect:[45,50,65,90],AP:{N:ap},F:4})));
  const original=await pdf.save(),{presented}=await engine.inspect(original);
  const before=await pixels(original),after=await pixels(presented);
  const diffs=[];for(let i=0;i<before.length;i+=4) if(!before.subarray(i,i+4).equals(after.subarray(i,i+4))) diffs.push([i/4,[...before.subarray(i,i+4)],[...after.subarray(i,i+4)]]);
  expect(diffs.slice(0,10)).toEqual([]);
  const clean=await PDFDocument.load(presented);
  expect(clean.catalog.has(n('AcroForm'))).toBe(false);
  expect(clean.getPage(0).node.Annots()?.size()).toBe(0);
},20000);

it('refuses a visible stamp without an appearance',async()=>{
  const pdf=await PDFDocument.create(),page=pdf.addPage();
  page.node.addAnnot(pdf.context.register(pdf.context.obj({Type:'Annot',Subtype:'Stamp',Rect:[10,10,50,50],Contents:PDFString.of('Stamp')})));
  await expect(engine.inspect(await pdf.save())).rejects.toMatchObject({code:'document_incomplete_appearance'});
}, 20000);
