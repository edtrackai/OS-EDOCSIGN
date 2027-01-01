import { readFileSync } from 'node:fs';
import { expect,it } from 'vitest';
import { serve } from '../../server.js';

it('Compose allows the service shutdown window and actively running HTTP work can finish',async()=>{
  expect(readFileSync('compose.yaml','utf8')).toMatch(/stop_grace_period: 40s/);
  let entered!:()=>void,release!:()=>void;
  const started=new Promise<void>(resolve=>{entered=resolve;});
  const pending=new Promise<void>(resolve=>{release=resolve;});
  const service=await serve(async(_,res)=>{entered();await pending;res.end('finished');},0,
    {ping:async()=>{},close:async()=>{}},{start(){},async stop(){}},{info(){},warn(){},error(){}});
  try{
    const address=service.server.address();
    if(!address||typeof address==='string')throw new Error('Expected TCP port');
    const reply=fetch('http://127.0.0.1:'+address.port);
    await started;
    const closing=service.close();
    release();
    expect(await (await reply).text()).toBe('finished');
    await closing;
  }finally{release();await service.close();}
});
