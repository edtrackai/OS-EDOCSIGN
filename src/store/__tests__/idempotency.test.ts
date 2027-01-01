import {expect,it} from 'vitest';
import {database,databaseUrl} from './database.js';

it.skipIf(!databaseUrl)('waits for concurrent answers, takes over stale keys and cleans old records',async()=>{
  const db=await database();
  const at='2026-01-01T00:00:00.000Z';
  try {
    let begin!:()=>void,finish!:()=>void;
    const begun=new Promise<void>(r=>{begin=r;});
    const finished=new Promise<void>(r=>{finish=r;});
    const first=db.store.forAccount('a',async tx=>{
      expect(await tx.beginIdempotent('key','fingerprint',at)).toBeNull();
      begin();
      await finished;
      await tx.finishIdempotent('key',{status:201,body:{id:'r'}});
    });
    await begun;
    const second=db.store.forAccount('a',tx=>tx.beginIdempotent('key','fingerprint',at));
    finish();
    await first;
    expect(await second).toEqual({fingerprint:'fingerprint',response:{status:201,body:{id:'r'}}});
    await db.store.forAccount('a',async tx=>{
      expect(await tx.beginIdempotent('crash','fingerprint',at)).toBeNull();
      expect(await tx.beginIdempotent('crash','other','2026-01-01T00:11:00Z')).toEqual({fingerprint:'fingerprint',response:null});
      expect(await tx.beginIdempotent('crash','fingerprint','2026-01-01T00:09:59Z')).not.toBeNull();
      expect(await tx.beginIdempotent('crash','fingerprint','2026-01-01T00:10:00Z')).toBeNull();
    });
    expect(await db.store.system.hitRateLimit('key',1,60,at)).toBe(true);
    expect(await db.store.system.hitRateLimit('key',1,60,at)).toBe(false);
    await db.store.system.cleanUp('2026-02-02T00:00:00Z');
    expect(await db.store.forAccount('a',tx=>tx.beginIdempotent('key','new','2026-02-02T00:00:00Z'))).toBeNull();
    expect(await db.store.system.hitRateLimit('key',1,60,at)).toBe(true);
  } finally {await db.close();}
});
