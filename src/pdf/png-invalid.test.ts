import { expect, it } from 'vitest';
import { deflateSync } from 'node:zlib';
import { engine, fixture } from './fixtures.js';
import { assemble, chunk, header, end, makePng } from './png-fixtures.js';

it('rejects broken, truncated, oversized, animated, wrongly typed and blank signatures', async () => {
  const valid=makePng(6,8,true,false).png;
  const invalidCRC=Buffer.from(valid); invalidCRC[invalidCRC.length-1]=invalidCRC[invalidCRC.length-1]!^1;
  const data=chunk('IDAT',deflateSync(Buffer.from([0,0,0,0,255])));
  const cases: unknown[]=[
    'not a PNG', null, new Uint8Array([255,216,255]), valid.subarray(0,valid.length-3), invalidCRC,
    Buffer.alloc(1_000_001), assemble(header(6,8,4097,1),data,end), assemble(header(6,8,2001,2000),data,end),
    assemble(header(6,8,1,1),chunk('acTL',Buffer.alloc(8)),data,end),
    assemble(header(6,4,1,1),data,end), assemble(header(5,8,1,1),data,end),
    assemble(header(6,8,1,1),header(6,8,1,1),data,end),
    assemble(header(3,1,1,1),chunk('IDAT',deflateSync(Buffer.from([0,0]))),end),
    assemble(header(3,2,1,1),chunk('PLTE',Buffer.from([0,0,0])),chunk('IDAT',deflateSync(Buffer.from([0,64]))),end),
    assemble(header(6,8,1,1),chunk('IDAT',deflateSync(Buffer.from([5,0,0,0,255]))),end),
    assemble(header(6,8,1,1),chunk('IDAT',deflateSync(Buffer.from([0,0,0]))),end),
    assemble(header(6,8,1,1),chunk('IDAT',Buffer.from([1,2,3])),end),
    assemble(header(6,8,1,1),chunk('IDAT',Buffer.concat([deflateSync(Buffer.from([0,0,0,0,255])),Buffer.from([1])])),end),
    assemble(header(6,8,1,1),chunk('ABCD',Buffer.alloc(0)),data,end),
    makePng(2,8,false,false,'white').png, makePng(6,8,true,true,'transparent').png,
    makePng(0,16,true,true,'white').png, makePng(3,1,true,false,'white').png,
    assemble(header(0,16,1,1),chunk('tRNS',Buffer.from([0,0])),chunk('IDAT',deflateSync(Buffer.from([0,0,0]))),end),
    assemble(header(6,8,1,1),chunk('tRNS',Buffer.from([0])),data,end),
    assemble(header(6,8,1,1),chunk('IDAT',deflateSync(Buffer.alloc(6))),end),
  ];
  for(let i=0;i<cases.length;i+=4) await Promise.all(cases.slice(i,i+4).map(png=>expect(engine.assertSignatureImage(png as Uint8Array)).rejects.toMatchObject({code:'invalid_request'})));
  await expect(engine.assertSignatureImage(valid)).resolves.toBeUndefined();
},55000);

it('also refuses a blank image when sealing', async () => {
  const input=await fixture();
  input.signers[0]!.signature={method:'drawn',imagePng:makePng(6,8,true,true,'transparent').png};
  await expect(engine.seal(input)).rejects.toMatchObject({code:'invalid_request'});
},15000);
