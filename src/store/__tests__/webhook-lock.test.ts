import {expect,it} from 'vitest';
import {database,databaseUrl} from './database.js';

it.skipIf(!databaseUrl)('locks webhook endpoints within their own account',async()=>{
  const db=await database();
  try {
    await db.store.forAccount('a',tx=>tx.insertWebhookEndpoint({id:'e',accountId:'a',url:'https://example.com',events:['request.completed'],createdAt:'2026-01-01T00:00:00Z',secretCiphertext:'ciphertext',previousSecretCiphertext:null,previousSecretExpiresAt:null}));
    expect(await db.store.forAccount('b',tx=>tx.lockWebhookEndpoint('e'))).toBeNull();
    let locked!:()=>void,release!:()=>void;
    const ready=new Promise<void>(r=>{locked=r;});
    const hold=new Promise<void>(r=>{release=r;});
    const first=db.store.forAccount('a',async tx=>{
      const endpoint=(await tx.lockWebhookEndpoint('e'))!;
      locked();await hold;
      await tx.updateWebhookEndpoint({...endpoint,secretCiphertext:'updated'});
    });
    await ready;
    const second=db.store.forAccount('a',tx=>tx.lockWebhookEndpoint('e'));
    release();
    await first;
    expect((await second)?.secretCiphertext).toBe('updated');
  }finally{await db.close();}
});
