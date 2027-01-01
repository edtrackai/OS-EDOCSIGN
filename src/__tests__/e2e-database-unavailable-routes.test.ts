import { createServer, connect, type Socket } from 'node:net';
import { expect, it } from 'vitest';
import { databaseUrl } from '../store/__tests__/database.js';
import { integration, freePort, until } from './integration-fixture.js';
import { SENDER_CONFIRMATION, SignatureRequestSchema } from '../contract/index.js';
import { signFromLink } from '../../examples/outside-client/client.mjs';

it.skipIf(!databaseUrl)('API and page data return retryable errors during a database outage and the same key recovers', async () => {
  const f=await integration();
  const destination=new URL(f.config.databaseUrl);
  const port=await freePort();
  const sockets=new Set<Socket>();
  const proxy=createServer(client=>{
    const upstream=connect({host:destination.hostname,port:Number(destination.port)||5432});
    for(const socket of [client,upstream]){
      sockets.add(socket);socket.once('close',()=>sockets.delete(socket));
      socket.on('error',()=>socket.destroy());
    }
    client.pipe(upstream);upstream.pipe(client);
    client.once('close',()=>upstream.destroy());upstream.once('close',()=>client.destroy());
  });
  const start=()=>new Promise<void>((resolve,reject)=>{proxy.once('error',reject);proxy.listen(port,'127.0.0.1',()=>{proxy.off('error',reject);resolve();});});
  const stop=async()=>{for(const socket of sockets)socket.destroy();if(proxy.listening)await new Promise<void>(resolve=>proxy.close(()=>resolve()));};
  const through=new URL(destination);through.hostname='127.0.0.1';through.port=String(port);f.config.databaseUrl=through.toString();
  try{
    await start();const service=await f.start();const {client,apiKey}=await f.account(service);
    const doc=await client.uploadPdf(f.bytes,'test.pdf');
    const input={documentId:doc.id,title:'Outage test',senderName:'Sender',signers:[{key:'one',name:'Signer',email:'outage@example.com',order:1}],senderConfirmation:{version:SENDER_CONFIRMATION.version,accepted:true as const,confirmedBy:'Sender'}};
    const draft=await client.createRequest({...input,send:false});
    const placement=await client.createPlacementSession(draft.id);
    const pending=await f.request(client,'pending@example.com');const sign=await until(()=>f.mailbox('pending@example.com'));
    const completed=await f.request(client,'completed@example.com');await signFromLink(await until(()=>f.mailbox('completed@example.com')));
    await until(async()=> (await client.getRequest(completed.id)).status==='completed'||undefined);
    const files=await until(()=>f.mail.find(m=>m.to.email==='completed@example.com'&&m.text.includes('/files/'))?.text.match(/http:\/\/localhost:\d+\/files\/[^\s]+/)?.[0]);
    const apiHeaders={authorization:'Bearer '+apiKey};
    const call=(path:string,options:RequestInit={})=>fetch(f.config.baseUrl+path,options);
    const link=(url:string,suffix='')=>{const parsed=new URL(url);return call('/link'+parsed.pathname+suffix,{headers:{authorization:'Bearer '+new URLSearchParams(parsed.hash.slice(1)).get('t')}});};
    const create=()=>call('/v1/signature-requests',{method:'POST',headers:{...apiHeaders,'content-type':'application/json','idempotency-key':'outage-replay'},body:JSON.stringify(input)});
    await stop();
    const results=await Promise.all([
      call('/v1/documents/'+doc.id,{headers:apiHeaders}),call('/v1/signature-requests/'+pending.id,{headers:apiHeaders}),create(),
      link(sign),link(sign,'/document'),link(placement.url),link(placement.url,'/document'),link(files),link(files,'/sealed'),
    ]);
    for(const response of results){expect(response.status).toBe(503);expect(response.headers.get('retry-after')).toBeTruthy();expect(await response.json()).toMatchObject({error:{code:'unavailable'}});}
    await start();
    const created=await create();expect(created.status).toBe(201);const record=SignatureRequestSchema.parse(await created.json());
    const replay=await create();expect(replay.status).toBe(201);expect(await replay.json()).toEqual(record);
    expect((await client.getRequest(record.id)).id).toBe(record.id);
  }finally{await stop();await f.close();}
},55_000);
