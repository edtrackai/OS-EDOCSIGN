import { expect,it } from 'vitest';
import { databaseUrl } from '../../store/__tests__/database.js';
import { fixture,origin } from './fixture.js';

it.skipIf(!databaseUrl)('drafts check availability at creation and again when sent',async()=>{
  const f=await fixture(2.5*1024*1024+9);
  try{
    const draft=await f.create([1],false);
    const sent=await f.create([1]);
    await expect(f.create([1],false)).rejects.toMatchObject({code:'storage_limit'});
    await expect(f.service.sendRequest(f.caller,draft.id,origin)).rejects.toMatchObject({code:'storage_limit'});
    expect((await f.service.getRequest(f.caller,draft.id)).status).toBe('draft');
    await f.service.voidRequest(f.caller,sent.id,'Cancelled',origin);
    expect((await f.service.sendRequest(f.caller,draft.id,origin)).status).toBe('in_progress');
  }finally{await f.db.close();}
});

it.skipIf(!databaseUrl)('zero disables storage admission checks',async()=>{
  const f=await fixture(0);
  try{
    const draft=await f.create([1],false);
    expect((await f.create([1])).status).toBe('in_progress');
    expect((await f.service.sendRequest(f.caller,draft.id,origin)).status).toBe('in_progress');
  }finally{await f.db.close();}
});
