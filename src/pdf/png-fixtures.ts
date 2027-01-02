import { crc32, deflateSync } from 'node:zlib';
import { PDFDocument, PDFDict, PDFName, PDFRawStream, decodePDFRawStream } from 'pdf-lib';
import { expect } from 'vitest';
import { engine, fixture } from './fixtures.js';

export const magic = Buffer.from([137,80,78,71,13,10,26,10]);
export function chunk(type: string, data: Buffer) {
  const body = Buffer.concat([Buffer.from(type), data]);
  const length = Buffer.alloc(4), checksum = Buffer.alloc(4);
  length.writeUInt32BE(data.length); checksum.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, checksum]);
}
export function assemble(...chunks: Buffer[]) { return Buffer.concat([magic, ...chunks]); }
export function header(colour: number, depth: number, width=9, height=9, interlace=false) {
  const bytes = Buffer.alloc(13);
  bytes.writeUInt32BE(width); bytes.writeUInt32BE(height,4);
  bytes[8]=depth; bytes[9]=colour; bytes[12]=Number(interlace);
  return chunk('IHDR',bytes);
}
export const end = chunk('IEND', Buffer.alloc(0));
const adam7 = [[0,0,8,8],[4,0,8,8],[0,4,4,8],[2,0,4,4],[0,2,2,4],[1,0,2,2],[0,1,1,2]];

export function makePng(colour: number, depth: number, transparent: boolean, interlace: boolean, blank?: 'white' | 'transparent') {
  const size=9, max=2**depth-1, channels=({0:1,2:3,3:1,4:2,6:4} as Record<number,number>)[colour]!;
  const rgb=Buffer.alloc(size*size*3), alpha=Buffer.alloc(size*size,255);
  const palette=Buffer.from([0,0,0,255,255,255]);
  const samples: number[][] = [];
  for(let y=0;y<size;y++) for(let x=0;x<size;x++) {
    const dark=blank==='white'?false:(x*3+y*5)%7<3;
    const shade=dark?0:max;
    const opacity=blank==='transparent'?0:transparent?(dark?Math.ceil(max/2):0):max;
    const values=colour===0?[shade]:colour===2?[shade,dark?Math.floor(max/2):max,max]:colour===3?[dark?0:1]:colour===4?[shade,opacity]:[shade,dark?Math.floor(max/2):max,max,opacity];
    samples.push(values);
    const pixel=y*size+x;
    const toByte=(v:number)=>Math.round(v*255/max);
    if(colour===3) rgb.set(palette.subarray(values[0]!*3,values[0]!*3+3),pixel*3);
    else if(colour===0||colour===4) rgb.fill(toByte(shade),pixel*3,pixel*3+3);
    else rgb.set(values.slice(0,3).map(toByte),pixel*3);
    if(colour===4||colour===6) alpha[pixel]=toByte(opacity);
    else if(transparent) alpha[pixel]=dark?(colour===3?128:255):0;
  }
  const scanlines: Buffer[]=[];
  const distance=Math.ceil(channels*depth/8);
  for(const [startX,startY,dx,dy] of interlace?adam7:[[0,0,1,1]]) {
    let previous: Buffer | undefined;
    for(let y=startY!;y<size;y+=dy!) {
      const rowValues: number[]=[];
      for(let x=startX!;x<size;x+=dx!) rowValues.push(...samples[y*size+x]!);
      const row=Buffer.alloc(Math.ceil(rowValues.length*depth/8));
      rowValues.forEach((value,i)=>{
        if(depth===16) row.writeUInt16BE(value,i*2);
        else if(depth===8) row[i]=value;
        else {const bit=i*depth;row[bit>>>3]=row[bit>>>3]!|(value<<(8-depth-(bit&7)));}
      });
      const filter=y%5, encoded=Buffer.from(row);
      for(let i=0;i<row.length;i++) {
        const left=i>=distance?row[i-distance]!:0, up=previous?.[i]??0, diagonal=i>=distance?previous?.[i-distance]??0:0;
        const p=left+up-diagonal, a=Math.abs(p-left), b=Math.abs(p-up), c=Math.abs(p-diagonal);
        const paeth=a<=b&&a<=c?left:b<=c?up:diagonal;
        const prediction=[0,left,up,Math.floor((left+up)/2),paeth][filter]!;
        encoded[i]=row[i]!-prediction;
      }
      scanlines.push(Buffer.from([filter]),encoded); previous=row;
    }
  }
  const chunks=[header(colour,depth,size,size,interlace)];
  if(colour===3) chunks.push(chunk('PLTE',palette));
  if(transparent&&[0,2,3].includes(colour)) {
    const transparency=colour===3?Buffer.from([128,0]):Buffer.alloc(channels*2);
    if(colour!==3) for(let i=0;i<channels;i++) transparency.writeUInt16BE(max,i*2);
    chunks.push(chunk('tRNS',transparency));
  }
  chunks.push(chunk('IDAT',deflateSync(Buffer.concat(scanlines))),end);
  return { png:assemble(...chunks), rgb, alpha };
}

export async function checkFormats(colour: number, depths: number[]) {
  const examples=depths.flatMap(depth=>[false,true].flatMap(transparent=>[false,true].map(interlace=>makePng(colour,depth,transparent,interlace))));
  for (let i=0;i<examples.length;i+=4) await Promise.all(examples.slice(i,i+4).map(({png})=>engine.assertSignatureImage(png)));
  const input=await fixture();
  const signer=input.signers[0]!;
  input.signers=examples.map(({png},i)=>({...signer,signerId:String(i),signature:{method:'drawn',imagePng:png}}));
  input.placement={mode:'fields',fields:examples.map((_,i)=>({id:String(i),signerId:String(i),type:'signature',page:1,x:10+(i%5)*70,y:10+Math.floor(i/5)*60,width:60,height:50}))};
  const result=await engine.seal(input);
  const pdf=await PDFDocument.load(result.sealed);
  const images=pdf.getPage(0).node.Resources()!.lookup(PDFName.of('XObject'),PDFDict).values();
  expect(images).toHaveLength(examples.length);
  for(const [i,ref] of images.entries()) {
    const image=pdf.context.lookup(ref), expected=examples[i]!;
    if (!(image instanceof PDFRawStream)) throw new Error('Expected a PDF image stream');
    const ink = Buffer.alloc(expected.rgb.length);
    const opacity = Buffer.alloc(expected.alpha.length);
    for(let pixel=0;pixel<opacity.length;pixel++) {
      ink.set([70,110,220],pixel*3);
      const [r,g,b]=expected.rgb.subarray(pixel*3,pixel*3+3);
      const luminance=0.2126*r!+0.7152*g!+0.0722*b!;
      opacity[pixel]=Math.round(expected.alpha[pixel]!*Math.min(1,(255-luminance)/(255-(0.2126*70+0.7152*110+0.0722*220))));
    }
    const coverage=opacity.reduce((sum,a)=>sum+a,0)/(255*opacity.length);
    const maximum=0.85-0.79*Math.max(0,Math.min(1,(coverage-0.15)/0.35));
    for(let pixel=0;pixel<opacity.length;pixel++) opacity[pixel]=Math.round(opacity[pixel]!*maximum);
    expect(Buffer.from(decodePDFRawStream(image).decode())).toEqual(ink);
    const mask=image.dict.lookup(PDFName.of('SMask'));
    if(opacity.some(a=>a!==255)) {
      if (!(mask instanceof PDFRawStream)) throw new Error('Expected an alpha mask');
      expect(Buffer.from(decodePDFRawStream(mask).decode())).toEqual(opacity);
    } else expect(mask).toBeUndefined();
  }
}

/** A picture with 8 bits for each of red, green, blue and how opaque it is. */
export function drawPng(width: number, height: number, colour: (x: number, y: number) => readonly [number, number, number, number]): Buffer {
  const rows = Array.from({ length: height }, (_, y) => Buffer.from([0, ...Array.from({ length: width }, (_, x) => colour(x, y)).flat()]));
  return assemble(header(6, 8, width, height), chunk('IDAT', deflateSync(Buffer.concat(rows))), end);
}
