import {expect,it} from 'vitest';
import {databaseUrl} from '../../store/__tests__/database.js';
import {fixture} from './fixture.js';

it.skipIf(!databaseUrl)('creates requests and answers in the same supplied transaction',async()=>{
  const f=await fixture();
  try{
    const at='2026-01-01T00:00:00Z';
    await expect(f.db.store.forAccount(f.caller.accountId,async tx=>{
      await tx.beginIdempotent('key','fingerprint',at);
      await f.create([1],true,tx);
      throw new Error('rollback');
    })).rejects.toThrow('rollback');
    expect((await f.service.listRequests(f.caller,{limit:10})).data).toEqual([]);
    const create=()=>f.db.store.forAccount(f.caller.accountId,async tx=>{
      const prior=await tx.beginIdempotent('key','fingerprint',at);
      if(prior)return prior.response?.body;
      const r=await f.create([1],true,tx);
      await tx.finishIdempotent('key',{status:201,body:r});
      return r;
    });
    const [first,second]=await Promise.all([create(),create()]);
    expect(first).toEqual(second);
    expect((await f.service.listRequests(f.caller,{limit:10})).data).toHaveLength(1);
  }finally{await f.db.close();}
});
