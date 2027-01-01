import { expect,test,vi } from 'vitest';
import { fixture,fileDownload,id,apiKey } from './fixture.js';
import { stalledDownload,expectUnavailable } from './download-socket.js';

test('hung reads time out and release download places',async()=>{
  const f=await fixture(undefined,{idleMs:4000,readMs:350});
  const path='/v1/signature-requests/'+id+'/files/original';
  f.signing.readFile.mockImplementation(async()=>new Promise(()=>{}));
  const sockets=Array.from({length:8},()=>stalledDownload(f.baseUrl,path,apiKey));
  try{
    await vi.waitFor(()=>expect(f.signing.readFile).toHaveBeenCalledTimes(8));
    await expectUnavailable(await f.call(path));
    await new Promise(resolve=>setTimeout(resolve,500));
    f.signing.readFile.mockResolvedValue(fileDownload(new Uint8Array([1,2,3])));
    const response=await f.call(path);
    expect(response.status).toBe(200);
    expect((await response.arrayBuffer()).byteLength).toBe(3);
  }finally{sockets.forEach(socket=>socket.destroy());await f.close();}
});
