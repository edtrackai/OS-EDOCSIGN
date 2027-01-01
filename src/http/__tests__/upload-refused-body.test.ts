import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { request } from 'node:http';
import { expect,it } from 'vitest';
import { fixture,apiKey } from './fixture.js';
import { pendingUpload,waitForAdmissions } from './upload-fixture.js';

it('returns a complete 503 after draining a still-sending bounded PDF',async()=>{
  const f=await fixture();const held=[pendingUpload(f),pendingUpload(f),pendingUpload(f)];
  try{
    await waitForAdmissions(f,3);
    const size=8*1024*1024;
    const upload=request(f.baseUrl+'/v1/documents',{method:'POST',headers:{authorization:'Bearer '+apiKey,'content-type':'application/pdf','content-length':String(size),'idempotency-key':randomUUID()}});
    const result=new Promise<number|undefined>((resolve,reject)=>{
      upload.on('error',reject);upload.on('response',response=>{response.resume();response.on('end',()=>resolve(response.statusCode));response.on('error',reject);});
    });
    void result.catch(()=>{});
    try{
      for(let offset=0;offset<size;offset+=512*1024){
        if(!upload.write(Buffer.alloc(512*1024)))await once(upload,'drain');
      }
      upload.end();expect(await result).toBe(503);expect(f.signing.uploadDocument).not.toHaveBeenCalled();
    }finally{upload.destroy();}
  }finally{held.forEach(item=>item.req.destroy());await f.close();}
});
