import { expect,it } from 'vitest';
import { databaseUrl } from '../../store/__tests__/database.js';
import { fixture,collect,origin } from './fixture.js';

it.skipIf(!databaseUrl)('a sent request can resend, sign and seal after actual storage exceeds the allowance',async()=>{
  const limit=2.5*1024*1024+9;
  const f=await fixture(limit);
  try{
    const request=await f.create([1]);
    await f.db.blobs.put(f.caller.accountId,'previous-output',Buffer.alloc(limit));
    await expect(f.create([1])).rejects.toMatchObject({code:'storage_limit'});
    f.advance(60000);
    await f.service.resendRequest(f.caller,request.id,origin);
    await f.invite();
    await f.sign(request.id,f.token(f.messages.length-1));
    expect((await f.service.getRequest(f.caller,request.id)).status).toBe('completing');
    await f.finalise(request.id);
    expect((await f.service.getRequest(f.caller,request.id)).status).toBe('completed');
    expect((await collect(await f.service.readFile(f.caller,request.id,'sealed'))).length).toBeGreaterThan(0);
    expect((await collect(await f.service.readFile(f.caller,request.id,'certificate'))).length).toBeGreaterThan(0);
  }finally{await f.db.close();}
});
