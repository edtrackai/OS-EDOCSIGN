import {expect,it} from 'vitest';
import {database,databaseUrl,expireLease} from './database.js';

it.skipIf(!databaseUrl)('filters jobs, reclaims expired leases and retries permanent failures',async()=>{
  const db=await database();
  const at='2026-01-01T00:00:00.000Z';
  try {
    await db.store.forAccount('a',async tx=>{
      await tx.enqueue({kind:'finalise_request',accountId:'a',requestId:'r'},at);
      await tx.enqueue({kind:'invite_signer',accountId:'a',requestId:'r',signerId:'s',linkGeneration:1},at);
    });
    const claimed=await db.store.system.claimJobs(10,5,['finalise_request']);
    expect(claimed).toHaveLength(1);
    expect(await db.store.system.claimJobs(10,5,['finalise_request'])).toEqual([]);
    await expireLease(db.adminUrl,claimed[0]!.id);
    const again=await db.store.system.claimJobs(10,5,['finalise_request']);
    expect(again[0]?.attempt).toBe(2);
    await db.store.system.failClaim(again[0]!.id,again[0]!.attempt,'failure',null);
    expect(await db.store.system.claimJobs(10,5,['finalise_request'])).toEqual([]);
    expect(await db.store.system.retryFailedJobs()).toBe(1);
    expect((await db.store.system.claimJobs(10,5,['finalise_request']))[0]?.attempt).toBe(3);
    expect((await db.store.system.claimJobs(10,5,['invite_signer']))[0]?.job.kind).toBe('invite_signer');
  } finally {await db.close();}
});
