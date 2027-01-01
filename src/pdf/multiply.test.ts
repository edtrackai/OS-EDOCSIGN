import { expect, it } from 'vitest';
import { deflateSync } from 'node:zlib';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { PDFDocument, rgb } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { engine, fixture } from './fixtures.js';
import { assemble, chunk, end, header } from './png-fixtures.js';

it.each([[0,0,0],[70,110,220]])('keeps black text black and displays solid ink %s %s %s as the pen colour', async (r,g,b) => {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([400, 300]);
  page.drawText('Visible text', {x:60,y:190,size:22,color:rgb(0,0,0)});
  page.drawText('Pale text', {x:60,y:155,size:22,color:rgb(153/255,153/255,153/255)});
  page.drawText('Blue text', {x:60,y:120,size:22,color:rgb(70/255,110/255,220/255)});
  const input = await fixture(pdf);
  const pixels = Buffer.from([0,r,g,b,r,g,b,0,r,g,b,r,g,b]);
  const png = assemble(header(2,8,2,2),chunk('IDAT',deflateSync(pixels)),end);
  input.signers[0]!.signature = {method:'drawn',imagePng:png};
  input.placement = {mode:'fields',fields:[{id:'one',signerId:'one',type:'signature',page:1,x:50,y:55,width:120,height:120}]};
  await expect(engine.assertSignatureImage(png)).resolves.toBeUndefined();
  const sealed = await engine.seal(input);
  const standardFontDataUrl = join(dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json')), 'standard_fonts') + '/';
  async function render(bytes: Uint8Array) {
    const loading = getDocument({data:new Uint8Array(bytes),standardFontDataUrl});
    try {
      const doc = await loading.promise, read = await doc.getPage(1), viewport = read.getViewport({scale:1});
      const factory = doc.canvasFactory as {create(width:number,height:number):{canvas: NonNullable<Parameters<typeof read.render>[0]['canvas']>,context:NonNullable<Parameters<typeof read.render>[0]['canvasContext']>}};
      const {canvas,context} = factory.create(viewport.width,viewport.height);
      await read.render({canvas,canvasContext:context,viewport}).promise;
      return context.getImageData(50,55,120,120).data;
    } finally { await loading.destroy(); }
  }
  const before = await render(input.presented), after = await render(sealed.sealed);
  const luminance=(c:number[])=>c.map(v=>v/255).map(v=>v<=0.04045?v/12.92:((v+0.055)/1.055)**2.4).reduce((sum,v,i)=>sum+v*[0.2126,0.7152,0.0722][i]!,0);
  const contrast=(a:number[],b:number[]) => (luminance(a)+0.05)/(luminance(b)+0.05);
  const background=[244,246,253];
  let ink = 0, tinted = 0, pale=0, blue=0;
  for (let i = 0; i < before.length; i += 4) {
    if (before[i] === 0 && before[i+1] === 0 && before[i+2] === 0) {
      ink++;
      expect(after[i]).toBe(0);
      expect(after[i+1]).toBe(0);
      expect(after[i+2]).toBe(0);
    } else if (before[i]===153 && before[i+1]===153 && before[i+2]===153) {
      pale++; expect(contrast(background,Array.from(after.slice(i,i+3)))).toBeGreaterThan(2.75);
    } else if (before[i]===70 && before[i+1]===110 && before[i+2]===220) {
      blue++; expect(contrast(background,Array.from(after.slice(i,i+3)))).toBeGreaterThan(4.4);
    } else if (before[i] === 255 && before[i+1] === 255 && before[i+2] === 255) {
      tinted++;
      expect([after[i],after[i+1],after[i+2]]).toEqual([244,246,253]);
    }
  }
  expect(ink).toBeGreaterThan(30);
  expect(tinted).toBeGreaterThan(1000);
  expect(pale).toBeGreaterThan(30); expect(blue).toBeGreaterThan(30);
}, 15000);
