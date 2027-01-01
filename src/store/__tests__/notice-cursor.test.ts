import {expect,it} from 'vitest';
import pg from 'pg';
import {databaseUrl} from './database.js';
import {fixture,origin} from '../../lifecycle/__tests__/fixture.js';
import {deleteRecord} from '../index.js';

it.skipIf(!databaseUrl)('an outcome notice blocks deletion until delivered, including a failed notice',async()=>{
  const f=await fixture();const admin=new pg.Client({connectionString:f.db.adminUrl});await admin.connect();
  try{
    const r=await f.create([1]);await f.invite();await f.service.voidRequest(f.caller,r.id,'Cancelled',origin);
    const remove=()=>deleteRecord(admin,f.caller.accountId,'request',r.id,'Test',r.id,new Date().toISOString());
    await expect(remove()).rejects.toMatchObject({code:'invalid_state',waiting:1,failed:0});
    await expect(deleteRecord(admin,f.caller.accountId,'document',f.doc.id,'Test',f.doc.id,new Date().toISOString())).rejects.toMatchObject({code:'invalid_state',waiting:1,failed:0});
    const [job]=await f.db.store.system.claimJobs(1,60,['notify_outcome']);
    await f.db.store.system.failClaim(job!.id,job!.attempt,'failure',null);
    await expect(remove()).rejects.toMatchObject({code:'invalid_state',waiting:0,failed:1});
    await f.db.store.system.retryFailedJobs();
    const [again]=await f.db.store.system.claimJobs(1,60,['notify_outcome']);
    if(again?.job.kind!=='notify_outcome')throw new Error('Missing notice');
    await f.service.runNotifyOutcome(again.job);
    await f.db.store.system.completeClaim(again.id,again.attempt);
    await remove();
    await expect(f.service.getRequest(f.caller,r.id)).rejects.toMatchObject({code:'not_found'});
  }finally{await admin.end();await f.db.close();}
});

it.skipIf(!databaseUrl)('a deleted cursor record leaves the remaining list accessible',async()=>{
  const f=await fixture();const admin=new pg.Client({connectionString:f.db.adminUrl});await admin.connect();
  try{
    const old=await f.create([1],false);f.advance(1000);const newer=await f.create([1],false);
    const page=await f.service.listRequests(f.caller,{limit:1});expect(page.data[0]?.id).toBe(newer.id);
    const cursor=page.nextCursor!;
    await f.service.voidRequest(f.caller,newer.id,'Cancelled',origin);
    await deleteRecord(admin,f.caller.accountId,'request',newer.id,'Test',newer.id,new Date().toISOString());
    expect((await f.service.listRequests(f.caller,{limit:1,cursor})).data.map(r=>r.id)).toEqual([old.id]);
    await expect(f.service.listRequests(f.other,{limit:1,cursor})).rejects.toMatchObject({code:'invalid_request'});
    await expect(f.service.listRequests(f.caller,{limit:1,cursor:cursor.slice(0,-1)+(cursor.endsWith('A')?'B':'A')})).rejects.toMatchObject({code:'invalid_request'});
  }finally{await admin.end();await f.db.close();}
});
