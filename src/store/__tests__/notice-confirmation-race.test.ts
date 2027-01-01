import {expect,it} from 'vitest';
import pg from 'pg';
import {databaseUrl} from './database.js';
import {fixture,origin} from '../../lifecycle/__tests__/fixture.js';
import {deleteRecord,pendingOutcomeNotices} from '../index.js';

it.skipIf(!databaseUrl)('refuses an override if more notices are pending than the operator confirmed',async()=>{
  const f=await fixture();
  const admin=new pg.Client({connectionString:f.db.adminUrl});
  await admin.connect();
  try{
    const r=await f.create([1]);await f.invite();
    const preview=await pendingOutcomeNotices(admin,f.caller.accountId,'request',r.id);
    expect(preview).toEqual({waiting:0,failed:0});
    await f.service.voidRequest(f.caller,r.id,'Cancelled',origin);
    const remove=(maximum:number)=>deleteRecord(admin,f.caller.accountId,'request',r.id,'Test',r.id,new Date().toISOString(),true,maximum);
    await expect(remove(preview.waiting+preview.failed)).rejects.toMatchObject({code:'invalid_state',waiting:1,failed:0});
    expect((await f.service.getRequest(f.caller,r.id)).status).toBe('voided');
    await remove(1);
    await expect(f.service.getRequest(f.caller,r.id)).rejects.toMatchObject({code:'not_found'});
  }finally{await admin.end();await f.db.close();}
});
