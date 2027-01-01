import {expect,it} from 'vitest';
import pg from 'pg';
import {database,databaseUrl} from './database.js';

it.skipIf(!databaseUrl)('a small account gets a lease alongside hundreds of older jobs',async()=>{
  const db=await database();
  const at='2026-01-01T00:00:00Z';
  try{
    await db.store.forAccount('busy',async tx=>{
      for(let i=0;i<200;i++)await tx.enqueue({kind:'invite_signer',accountId:'busy',requestId:'r',signerId:String(i),linkGeneration:1},at);
      await tx.enqueue({kind:'finalise_request',accountId:'busy',requestId:'r'},at);
    });
    await db.store.forAccount('small',tx=>tx.enqueue({kind:'invite_signer',accountId:'small',requestId:'r',signerId:'s',linkGeneration:1},'2026-01-01T00:00:01Z'));
    const now='2026-01-01T00:00:02Z';
    const [otherKind]=await db.store.system.claimJobs(1,60,['finalise_request']);
    expect(otherKind?.job.accountId).toBe('busy');
    const first=await db.store.system.claimJobs(1,60,['invite_signer']);
    expect(first[0]?.job.accountId).toBe('busy');
    const second=await db.store.system.claimJobs(1,60,['invite_signer']);
    expect(second[0]?.job.accountId).toBe('small');
    await db.store.system.completeClaim(second[0]!.id,second[0]!.attempt);
    await db.store.forAccount('small',tx=>tx.enqueue({kind:'invite_signer',accountId:'small',requestId:'r',signerId:'s',linkGeneration:2},now));
    await db.store.system.completeClaim(first[0]!.id,first[0]!.attempt);
    const batch=await db.store.system.claimJobs(2,60,['invite_signer']);
    expect(batch.map(j=>j.job.accountId)).toEqual(['busy','small']);
    const parallel=await Promise.all([db.store.system.claimJobs(10,60,['invite_signer']),db.store.system.claimJobs(10,60,['invite_signer'])]);
    expect(new Set(parallel.flat().map(j=>j.id)).size).toBe(20);
  }finally{await db.close();}
});

it.skipIf(!databaseUrl)('skips a locked oldest job and claims the next eligible one across kinds',async()=>{
  const db=await database();
  const admin=new pg.Client({connectionString:db.adminUrl});
  await admin.connect();
  try{
    await db.store.forAccount('a',async tx=>{
      await tx.enqueue({kind:'invite_signer',accountId:'a',requestId:'r',signerId:'oldest',linkGeneration:1},'2026-01-01T00:00:00Z');
      await tx.enqueue({kind:'notify_outcome',accountId:'a',requestId:'r',signerId:'next'},'2026-01-01T00:00:01Z');
    });
    await db.store.forAccount('b',tx=>tx.enqueue({kind:'invite_signer',accountId:'b',requestId:'r',signerId:'later',linkGeneration:1},'2026-01-01T00:00:02Z'));
    await admin.query('BEGIN');
    await admin.query("SELECT id FROM esign.jobs WHERE data->>'signerId'='oldest' FOR UPDATE");
    try{
      const jobs=await db.store.system.claimJobs(2,60,['invite_signer','notify_outcome']);
      expect(jobs.map(j=>j.job.kind)).toEqual(['notify_outcome','invite_signer']);
      expect(jobs.map(j=>j.job.accountId)).toEqual(['a','b']);
    }finally{await admin.query('ROLLBACK');}
    const [oldest]=await db.store.system.claimJobs(1,60);
    expect(oldest?.job).toMatchObject({signerId:'oldest'});
  }finally{await admin.end();await db.close();}
});
