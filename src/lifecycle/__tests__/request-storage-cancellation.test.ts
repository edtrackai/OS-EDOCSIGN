import { expect,it } from 'vitest';
import { databaseUrl } from '../../store/__tests__/database.js';
import { fixture,origin } from './fixture.js';

it.skipIf(!databaseUrl)('cancellation releases the reservation for a new request',async()=>{
  const f=await fixture(2.5*1024*1024+9);
  try{
    const request=await f.create([1]);
    await expect(f.create([1])).rejects.toMatchObject({code:'storage_limit'});
    await f.service.voidRequest(f.caller,request.id,'Cancelled',origin);
    expect((await f.create([1])).status).toBe('in_progress');
  }finally{await f.db.close();}
});
