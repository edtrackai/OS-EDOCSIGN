import { expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import { deflateSync } from 'node:zlib';
import { PDFDocument, PDFDict, PDFName, PDFNumber, PDFRawStream } from 'pdf-lib';
import { engine, fixture } from './fixtures.js';
import { assemble, chunk, header, end } from './png-fixtures.js';

it('validates and seals a four-megapixel signature near the data URL size limit', async () => {
  const width=2000, height=2000, stride=width*3+1;
  const pixels=Buffer.alloc(stride*height,255), ink=randomBytes(width*3*120);
  for(let row=0;row<height;row++) pixels[row*stride]=0;
  for(let row=0;row<120;row++) ink.copy(pixels,row*stride+1,row*width*3,(row+1)*width*3);
  const png=assemble(header(2,8,width,height),chunk('IDAT',deflateSync(pixels)),end);
  expect(png.length).toBeGreaterThan(700_000);
  expect(png.length).toBeLessThan(750_000);
  try { await engine.assertSignatureImage(png); } catch(error) {
    if (!(error instanceof Error) || !('code' in error) || error.code !== 'unavailable') throw error;
    await engine.assertSignatureImage(png);
  }
  const input=await fixture();
  input.signers[0]!.signature={method:'drawn',imagePng:png};
  const {sealed}=await engine.seal(input);
  const pdf=await PDFDocument.load(sealed);
  const image=pdf.context.lookup(pdf.getPage(1).node.Resources()!.lookup(PDFName.of('XObject'),PDFDict).values()[0]);
  if (!(image instanceof PDFRawStream)) throw new Error('Expected a PDF image stream');
  expect(image.dict.lookup(PDFName.of('Width'),PDFNumber).asNumber()).toBe(width);
  expect(image.dict.lookup(PDFName.of('Height'),PDFNumber).asNumber()).toBe(height);
}, 50000);
