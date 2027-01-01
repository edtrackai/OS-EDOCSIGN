import {it, expect} from 'vitest';
import {existsSync} from 'node:fs';
import {LIMITS} from '../../contract/index.js';
import { drawingMeetsLimits } from '../client/logic.js';

function image(width: number, height: number, inkWidth: number, inkHeight: number, opacity=255) {
  const data = new Uint8ClampedArray(width*height*4);
  for(let y=0;y<inkHeight;y++)for(let x=0;x<inkWidth;x++)data.set([70,110,220,opacity],(y*width+x)*4);
  return {width,height,data};
}
it('requires the PDF engine’s minimum printed ink area and span',()=>{
  expect(drawingMeetsLimits(image(600,180,20,3))).toBe(false);
  expect(drawingMeetsLimits(image(600,180,40,1))).toBe(true);
  expect(drawingMeetsLimits(image(600,180,39,1))).toBe(false);
  expect(drawingMeetsLimits(image(600,180,40,1,127))).toBe(false);
  expect(drawingMeetsLimits(image(600,180,100,3))).toBe(true);
  expect(drawingMeetsLimits(image(600,180,0,0))).toBe(false);
});

it('uses the published strength, pixel count, area and span thresholds',async()=>{
  const {drawnSignatureLimits,boxMinimum}=await import('../client/logic.js');
  expect(drawnSignatureLimits).toEqual({minStrength:128,minDarkPixels:2,minAreaPt2:0.4,minSpanPt:4});
  expect(boxMinimum('signature')).toEqual({width:60,height:18});
});

const pdfLimits = new URL('../../pdf/signature-ink.mjs',import.meta.url);
it.skipIf(!existsSync(pdfLimits))('matches the PDF export after the parts are joined',async()=>{
  const {drawnSignatureLimits,boxMinimum}=await import('../client/logic.js');
  const pdf=await import(pdfLimits.href);
  expect(drawnSignatureLimits).toEqual(pdf.drawnSignatureLimits);
  expect(boxMinimum('signature')).toEqual(Reflect.get(LIMITS,'signatureBoxMinPt'));
  expect(boxMinimum('name')).toEqual(Reflect.get(LIMITS,'textBoxMinPt'));
});
