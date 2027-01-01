import { expect,test } from 'vitest';
import { fixture } from './fixture.js';
import { pendingUpload } from './upload-fixture.js';
test('shutdown waits for a disconnected upload to finish its transaction',async()=>{
  let savedAtClose=false;
  const f=await fixture(undefined,undefined,{storeClosed:()=>{savedAtClose=[...f.records.values()][0]?.response?.status===201;}});
  let entered!:()=>void,release!:()=>void;
  const started=new Promise<void>(resolve=>{entered=resolve;});
  const gate=new Promise<void>(resolve=>{release=resolve;});
  f.signing.uploadDocument.mockImplementationOnce(async()=>{entered();await gate;return {id:'doc_'+'a'.repeat(26)};});
  const upload=pendingUpload(f);
  try{
    upload.req.end('pdf');
    await started;
    upload.req.destroy();
    await upload.response.catch(()=>{});
    let closed=false;
    const closing=f.close().then(()=>{closed=true;});
    await new Promise(resolve=>setTimeout(resolve,50));
    expect(closed).toBe(false);
    release();
    await closing;
    expect(savedAtClose).toBe(true);
  }finally{release();await f.close();}
});

test('the shared shutdown deadline bounds disconnected work',async()=>{
  let storageClosed=false;
  const f=await fixture(undefined,undefined,{storeClosed:()=>{storageClosed=true;}});
  let entered!:()=>void,release!:()=>void;
  const started=new Promise<void>(resolve=>{entered=resolve;});
  const gate=new Promise<void>(resolve=>{release=resolve;});
  f.signing.uploadDocument.mockImplementationOnce(async()=>{entered();await gate;return {id:'doc_'+'a'.repeat(26)};});
  const upload=pendingUpload(f);
  try{
    upload.req.end('pdf');
    await started;
    upload.req.destroy();
    await upload.response.catch(()=>{});
    const start=Date.now();
    await f.close();
    expect(Date.now()-start).toBeGreaterThanOrEqual(900);
    expect(Date.now()-start).toBeLessThan(2500);
    expect(storageClosed).toBe(true);
    expect(f.logger.warn).toHaveBeenCalledWith('shutdown_drain_timeout',{kind:'http_request',method:'POST',route:'/v1/documents'});
  }finally{release();await f.close();}
});
