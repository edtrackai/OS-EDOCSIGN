import { setTimeout as delay } from 'node:timers/promises';
import { expect, test } from 'vitest';
import { fixture,id } from './fixture.js';

test('a download continues while pieces make progress past the idle interval',async()=>{
  const f=await fixture(undefined,{idleMs:500});
  try {
    f.signing.readFile.mockResolvedValue({
      size:10,
      pieces:{async *[Symbol.asyncIterator](){
        for(let i=0;i<10;i++){
          await delay(100);
          yield Uint8Array.of(i);
        }
      }},
    });
    const start=Date.now();
    const response=await f.call('/v1/signature-requests/'+id+'/files/original');
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(Uint8Array.from({length:10},(_,i)=>i));
    expect(Date.now()-start).toBeGreaterThan(500);
  }finally{await f.close();}
},5000);
