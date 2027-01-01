import { randomBytes } from 'node:crypto';
import { expect,it } from 'vitest';
import { databaseUrl } from '../store/__tests__/database.js';
import { integration,until } from './integration-fixture.js';
import { completed,emailed,linkCall,operator } from './round-two-fixture.js';
import { signFromLink } from '../../examples/outside-client/client.mjs';

it.skipIf(!databaseUrl)('a key change never sends an invalid waiting invitation and an operator replaces live links',async()=>{
  const f=await integration();
  try{
    let service=await f.start();const {client}=await f.account(service);
    const first=await f.request(client,'live@example.com');const old=await emailed(f,'live@example.com','sign');
    await f.stop(service);service=await f.start(false);
    const second=await f.request(client,'waiting@example.com');
    await f.stop(service);f.config.linkKey=randomBytes(32);service=await f.start();
    const waiting=await emailed(f,'waiting@example.com','sign');
    expect((await linkCall(waiting)).status).toBe(200);
    await until(async()=> (await client.evidence(second.id)).some(event=>event.type==='resent'&&event.reason==='Link key changed')?true:undefined);
    const before=f.mail.length;
    await f.stop(service);await operator(f,'reissue-links');await f.start();
    expect((await linkCall(waiting)).status).toBe(404);
    expect((await linkCall(old)).status).toBe(404);
    for(const [email,id] of [['live@example.com',first.id],['waiting@example.com',second.id]] as const){
      const link=await emailed(f,email,'sign',before);expect(link).not.toBe(old);
      await signFromLink(link);await completed(client,id);
    }
  }finally{await f.close();}
},55_000);
