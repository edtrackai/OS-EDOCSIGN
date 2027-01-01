import { expect, it } from 'vitest';
import { crc32, deflateSync } from 'node:zlib';
import { PDFDocument, PDFName, degrees } from 'pdf-lib';
import { getDocument, OPS } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { engine, fixture } from './fixtures.js';

function png(): Uint8Array {
  function chunk(type: string, data: Buffer) {
    const body = Buffer.concat([Buffer.from(type),data]);
    const size = Buffer.alloc(4), checksum = Buffer.alloc(4);
    size.writeUInt32BE(data.length); checksum.writeUInt32BE(crc32(body));
    return Buffer.concat([size,body,checksum]);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(4); header.writeUInt32BE(4,4); header[8]=8; header[9]=2;
  const rows=Buffer.alloc(4*13,255);
  for (let y=0;y<4;y++) rows[y*13]=0;
  for (const [x,y,r,g,b] of [[0,0,0,0,0],[3,0,180,180,180],[0,3,220,220,220],[3,3,130,130,130]]) rows.set([r!,g!,b!],y!*13+1+x!*3);
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',header),chunk('IDAT',deflateSync(rows)),chunk('IEND',Buffer.alloc(0))]);
}

it('places a drawn PNG and separate name and date marks by signer ID', async () => {
  const pdf = await PDFDocument.create(); const page=pdf.addPage([400,500]); page.setRotation(degrees(90));
  const input = await fixture(pdf);
  input.signers.push({...input.signers[0]!, signerId:'two', name:'Δοκιμή', signature:{method:'drawn',imagePng:png()}});
  input.placement={mode:'fields',fields:[
    {id:'a',signerId:'two',type:'signature',page:1,x:30,y:20,width:100,height:50},
    {id:'b',signerId:'two',type:'name',page:1,x:30,y:90,width:100,height:30},
    {id:'c',signerId:'one',type:'date',page:1,x:30,y:130,width:150,height:30},
  ]};
  const result=await engine.seal(input);
  const doc=await getDocument({data:result.sealed}).promise;
  try {
    const read=await doc.getPage(1);
    const ops=await read.getOperatorList();
    const transform=ops.argsArray[ops.fnArray.indexOf(OPS.transform)];
    expect(transform[4]).toBeCloseTo(70); expect(transform[5]).toBeCloseTo(55);
    const items=(await read.getTextContent()).items;
    expect(items).toContainEqual(expect.objectContaining({str:'Δοκιμή'}));
    expect(items).toContainEqual(expect.objectContaining({str:'2026-01-01 UTC'}));
  } finally { await doc.cleanup(); }
}, 20000);


it('renders an asymmetric PNG upright on all four rotations despite an unclosed graphics state', async () => {
  const pdf = await PDFDocument.create();
  for (const rotation of [0,90,180,270]) {
    const page = pdf.addPage([250,300]);
    page.setCropBox(10,20,200,250);
    page.setRotation(degrees(rotation));
    page.node.set(PDFName.of('Contents'),pdf.context.register(pdf.context.flateStream('q 2 0 0 2 120 145 cm 1 0 1 rg 0 0 10 10 re f')));
  }
  const input = await fixture(pdf);
  input.signers[0]!.signature = {method:'drawn',imagePng:png()};
  input.placement = {mode:'fields',fields:[1,2,3,4].map(page=>({id:String(page),signerId:'one',type:'signature',page,x:30,y:20,width:80,height:80}))};
  const result=await engine.seal(input);
  const loading = getDocument({data:result.sealed});
  const doc=await loading.promise;
  try {
    for (let page=1;page<=4;page++) {
      const read=await doc.getPage(page);
      const viewport=read.getViewport({scale:1});
      const factory=doc.canvasFactory as {create(width:number,height:number):{canvas: NonNullable<Parameters<typeof read.render>[0]['canvas']>,context:NonNullable<Parameters<typeof read.render>[0]['canvasContext']>}};
      const {canvas,context}=factory.create(viewport.width,viewport.height);
      await read.render({canvas,canvasContext:context,viewport}).promise;
      const pixel=(x:number,y:number)=>Array.from(context.getImageData(x,y,1,1).data);
      for(const [x,y,shade] of [[40,30,0],[100,30,180],[40,90,220],[100,90,130]]) {
        const strength=Math.round(255*Math.min(1,(255-shade!)/(255-(0.2126*70+0.7152*110+0.0722*220))));
        const coverage=[0,180,220,130].reduce((sum,v)=>sum+Math.round(255*Math.min(1,(255-v)/(255-(0.2126*70+0.7152*110+0.0722*220)))),0)/(16*255);
        const maximum=0.85-0.79*Math.max(0,Math.min(1,(coverage-0.15)/0.35));
        const expected=[70,110,220].map(c=>Math.round(255-(255-c)*Math.round(strength*maximum)/255));
        const actual=pixel(x!,y!);
        expected.forEach((value,i)=>expect(Math.abs(Number(actual[i])-value)).toBeLessThanOrEqual(1));
        expect(actual[3]).toBe(255);
      }
      expect(pixel(25,25)).toEqual([255,255,255,255]);
      const [originalX,originalY]=viewport.convertToViewportPoint(130,155);
      expect(pixel(originalX!,originalY!)).toEqual([255,0,255,255]);
    }
  } finally { await loading.destroy(); }
},20000);
