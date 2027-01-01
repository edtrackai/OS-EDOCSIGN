import { setTimeout as delay } from 'node:timers/promises';
import { expect,test } from 'vitest';
import { fixture,id,token,fileDownload } from './fixture.js';
test('continuous progress cannot extend the total deadline or retain link places',async()=>{
  const f=await fixture(undefined,{idleMs:1000,totalMs:300});
  const path='/link/sign/'+id+'/document';
  const headers={authorization:'Bearer '+token};
  try{
    f.signing.readSigningDocument.mockResolvedValue({size:100,pieces:{async *[Symbol.asyncIterator](){
      for(let n=0;n<100;n++){await delay(50);yield Uint8Array.of(n);}
    }}});
    const replies=await Promise.all([f.call(path,{headers}),f.call(path,{headers})]);
    expect((await f.call(path,{headers})).status).toBe(503);
    for(const reply of replies)await expect(reply.arrayBuffer()).rejects.toBeDefined();
    f.signing.readSigningDocument.mockResolvedValue(fileDownload(Uint8Array.of(1)));
    expect(await (await f.call(path,{headers})).arrayBuffer()).toEqual(Uint8Array.of(1).buffer);
  }finally{await f.close();}
});
