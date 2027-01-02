import {expect,it} from 'vitest';
import {database,databaseUrl,expireLease} from './database.js';

it.skipIf(!databaseUrl)('seed 1106: an old worker cannot acknowledge or fail a renewed lease after a clock jump',async()=>{
  const db=await database();
  try{
    const start='2026-01-01T00:00:00Z';
    await db.store.forAccount('a',tx=>tx.enqueue({kind:'finalise_request',accountId:'a',requestId:'r'},start));
    const [old]=await db.store.system.claimJobs(1,10);
    await expireLease(db.adminUrl,old!.id);
    const [renewed]=await db.store.system.claimJobs(1,10);
    expect(renewed!.attempt).toBe(2);
    await db.store.system.completeClaim(old!.id,old!.attempt);
    await db.store.system.failClaim(old!.id,old!.attempt,'stale',null);
    expect(await db.store.system.claimJobs(1,10)).toEqual([]);
    await expireLease(db.adminUrl,renewed!.id);
    const [next]=await db.store.system.claimJobs(1,10);
    expect(next!.attempt).toBe(3);
    await db.store.system.completeClaim(next!.id,next!.attempt);
    expect(await db.store.system.claimJobs(1,10)).toEqual([]);
  }finally{await db.close();}
});

it.skipIf(!databaseUrl)('seed 1106: a worker finishing after a forward clock jump cannot delete the next worker lease',async()=>{
  const db=await database();
  try{
    const start='2026-01-01T00:00:00Z';
    await db.store.forAccount('a',tx=>tx.enqueue({kind:'finalise_request',accountId:'a',requestId:'r'},start));
    let entered!:()=>void,release!:()=>void;
    const ready=new Promise<void>(r=>{entered=r;});
    const hold=new Promise<void>(r=>{release=r;});
    const {createWorker}=await import('../../worker/index.js');
    const worker=createWorker({system:db.store.system,clock:{now:()=>new Date(start)},logger:{info(){},warn(){},error(){}},
      signing:{async runFinalise(){entered();await hold;},async runInviteSigner(){},async runNotifyOutcome(){},async runRemindSigner(){},async expireDue(){return 0;},async remindDue(){return 0;}},
      webhooks:{async runFanOut(){},async runDelivery(){}},retryDelaySeconds:()=>null});
    const first=worker.tick();
    await ready;
    try{
      const admin=await import('pg').then(({default:pg})=>new pg.Client({connectionString:db.adminUrl}));
      await admin.connect();
      try { await admin.query("UPDATE esign.jobs SET lease=clock_timestamp()-interval '1 second' WHERE lease IS NOT NULL"); } finally {await admin.end();}
      const [renewed]=await db.store.system.claimJobs(1,600);
      expect(renewed?.attempt).toBe(2);
    }finally{release();await first;}
    const admin=await import('pg').then(({default:pg})=>new pg.Client({connectionString:db.adminUrl}));
    await admin.connect();
    try { await admin.query("UPDATE esign.jobs SET lease=clock_timestamp()-interval '1 second' WHERE lease IS NOT NULL"); } finally {await admin.end();}
    const [next]=await db.store.system.claimJobs(1,600);
    expect(next?.attempt).toBe(3);
  }finally{await db.close();}
});
