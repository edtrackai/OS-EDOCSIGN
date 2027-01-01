import { createHash,createHmac } from 'node:crypto';
import { expect,it,vi } from 'vitest';
import { databaseUrl } from '../../store/__tests__/database.js';
import { databaseDownload } from './database-download-fixture.js';
import { stalledDownload } from './download-socket.js';
import * as storeModule from '../../store/index.js';

it.skipIf(!databaseUrl)('thirty slow link readers leave room for another signer of the same account',async()=>{
  const create=storeModule.createPostgresBlobStore;
  let started=0;
  const spy=vi.spyOn(storeModule,'createPostgresBlobStore').mockImplementation(async config=>{
    const store=await create(config);
    return {...store,async readRange(a,k,o,l){if(o===0)started++;return store.readRange(a,k,o,l);}};
  });
  const d=await databaseDownload();
  const sockets:ReturnType<typeof stalledDownload>[]=[];
  try{
    const links=await Promise.all(Array.from({length:16},async()=>{
      const r=await d.create();
      return {path:'/link/sign/'+r.id+'/document',token:createHmac('sha256',d.f.config.linkKey).update(r.id+'.'+r.signers[0]!.id+'.1').digest('base64url')};
    }));
    for(const link of links.slice(0,15))for(let n=0;n<2;n++)sockets.push(stalledDownload(d.f.config.baseUrl,link.path,link.token));
    await vi.waitFor(()=>expect(started).toBe(30),{timeout:10_000});
    const free=links[15]!;
    const response=await fetch(d.f.config.baseUrl+free.path,{headers:{authorization:'Bearer '+free.token}});
    expect(response.status).toBe(200);
    const hash=createHash('sha256');let size=0;
    const reader=response.body!.getReader();
    for(;;){const next=await reader.read();if(next.done)break;hash.update(next.value);size+=next.value.byteLength;}
    expect(size).toBe(d.size);
    expect(hash.digest('hex')).toBe(d.expected);
    expect(started).toBe(31);
  }finally{sockets.forEach(socket=>socket.destroy());await d.f.close();spy.mockRestore();}
},45_000);
