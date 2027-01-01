import pg from 'pg';
import {expect,it} from 'vitest';
import {databaseUrl} from '../../store/__tests__/database.js';
import {fixture,origin} from './fixture.js';

it.skipIf(!databaseUrl)('seed 1103: admission waits for its lock timeout when an upload remains blocked',async()=>{
  const f=await fixture();
  const admin=new pg.Client({connectionString:f.db.adminUrl});
  await admin.connect();
  try{
    const r=await f.create([1],false);
    await admin.query('BEGIN');
    await admin.query("SELECT pg_advisory_xact_lock(hashtextextended('esign.blob:' || $1,0))",[f.caller.accountId]);
    try{
      const started=Date.now();
      await expect(f.create([1])).rejects.toMatchObject({code:'unavailable'});
      expect(Date.now()-started).toBeGreaterThanOrEqual(2800);
      expect(Date.now()-started).toBeLessThan(6000);
      await expect(f.service.sendRequest(f.caller,r.id,origin)).rejects.toMatchObject({code:'unavailable'});
    }finally{await admin.query('ROLLBACK');}
    expect((await f.service.sendRequest(f.caller,r.id,origin)).status).toBe('in_progress');
  }finally{await admin.end();await f.db.close();}
},12_000);

it.skipIf(!databaseUrl)('seed 1101: reservation includes 1.5 MiB for every signer',async()=>{
  const f=await fixture(4*1024*1024+9);
  try{
    await expect(f.create([1,1,1])).rejects.toMatchObject({code:'storage_limit'});
    expect((await f.create([1,1])).status).toBe('in_progress');
    await expect(f.create([1])).rejects.toMatchObject({code:'storage_limit'});
  }finally{await f.db.close();}
});

it.skipIf(!databaseUrl)('allows creation during an upload when the storage limit is disabled',async()=>{
  const f=await fixture(0);
  const admin=new pg.Client({connectionString:f.db.adminUrl});
  try{
    await admin.connect();await admin.query('BEGIN');
    await admin.query("SELECT pg_advisory_xact_lock(hashtextextended('esign.blob:' || $1,0))",[f.caller.accountId]);
    try{expect((await f.create([1],false)).status).toBe('draft');}
    finally{await admin.query('ROLLBACK');}
  }finally{await admin.end();await f.db.close();}
});
