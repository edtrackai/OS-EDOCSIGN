import {expect,it} from 'vitest';
import {databaseUrl} from '../../store/__tests__/database.js';
import {fixture} from './fixture.js';

it.skipIf(!databaseUrl)('a failing oldest expiry does not block others even with a limit of one',async()=>{
  const f=await fixture();
  try{
    const oldest=await f.create([1]);
    f.advance(1000);
    const next=await f.create([1]);
    f.failExpiry(oldest.id);
    f.advance(15*86400000);
    expect(await f.service.expireDue(1)).toBe(1);
    expect((await f.service.getRequest(f.caller,next.id)).status).toBe('expired');
    expect((await f.service.getRequest(f.caller,oldest.id)).status).toBe('in_progress');
    expect(f.failures).toContainEqual({requestId:oldest.id,kind:'expire_due',code:'internal_error',error:expect.any(Error)});
  }finally{await f.db.close();}
});
