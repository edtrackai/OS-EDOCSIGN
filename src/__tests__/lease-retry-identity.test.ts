import {expect,it} from 'vitest';
import {database,databaseUrl,expireLease} from '../store/__tests__/database.js';
it.skipIf(!databaseUrl)('an operator retry must not reuse the identity of an earlier claim',async()=>{
  const db=await database();const at='2026-01-01T00:00:00Z';
  try{
    await db.store.forAccount('a',tx=>tx.enqueue({kind:'invite_signer',accountId:'a',requestId:'r',signerId:'s',linkGeneration:1},at));
    const [old]=await db.store.system.claimJobs(1,30);
    await db.store.system.failClaim(old!.id,old!.attempt,'failure',null);
    await db.store.system.retryFailedJobs();
    const [next]=await db.store.system.claimJobs(1,30);
    expect(next?.id).toBe(old?.id);
    expect(await db.store.system.completeClaim(old!.id,old!.attempt)).toBe(false);
    expect(next!.attempt).toBeGreaterThan(old!.attempt);
    await expireLease(db.adminUrl,next!.id);
    const reclaimed=await db.store.system.claimJobs(1,30);
    expect(reclaimed[0]?.id).toBe(next?.id);
  }finally{await db.close();}
});
