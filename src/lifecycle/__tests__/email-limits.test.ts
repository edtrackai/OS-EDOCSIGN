import {expect,it} from 'vitest';
import {databaseUrl} from '../../store/__tests__/database.js';
import {fixture,origin} from './fixture.js';

it.skipIf(!databaseUrl)('counts recipient and account email allowance atomically, with a resend wait',async()=>{
  const f=await fixture(0,2);
  try{
    const r=await f.create([1]);
    await expect(f.service.resendRequest(f.caller,r.id,origin)).rejects.toMatchObject({code:'email_limit'});
    f.advance(60000);
    await f.service.resendRequest(f.caller,r.id,origin);
    await expect(f.create([1])).rejects.toMatchObject({code:'email_limit'});
    expect((await f.service.listRequests(f.caller,{limit:10})).data).toHaveLength(1);
    f.advance(86400000);
    await expect(f.create([1])).resolves.toMatchObject({status:'in_progress'});
  }finally{await f.db.close();}
});
it.skipIf(!databaseUrl)('zero allowance refuses a new send but still permits drafts',async()=>{
  const f=await fixture(0,0);
  try{
    const r=await f.create([1],false);
    await expect(f.service.sendRequest(f.caller,r.id,origin)).rejects.toMatchObject({code:'email_limit'});
    expect((await f.service.getRequest(f.caller,r.id)).status).toBe('draft');
  }finally{await f.db.close();}
});
