import {expect,it} from 'vitest';
import pg from 'pg';
import {databaseUrl} from '../../store/__tests__/database.js';
import {deleteRecord} from '../../store/index.js';
import {fixture} from './fixture.js';

it.skipIf(!databaseUrl).each([false,true])('an erased signed file is inaccessible (files link=%s)',async viaLink=>{
  const f=await fixture();const size=f.db.blobs.size.bind(f.db.blobs);
  const admin=new pg.Client({connectionString:f.db.adminUrl});
  try{
    await admin.connect();
    const r=await f.create([1]);await f.invite();await f.sign(r.id,f.token(0));await f.finalise(r.id);
    const [outcome]=await f.db.store.system.claimJobs(1,60,['notify_outcome']);
    if(outcome?.job.kind!=='notify_outcome')throw new Error('Expected outcome');
    await f.service.runNotifyOutcome(outcome.job);
    const token=f.token(1);
    let interrupted=false;
    f.db.blobs.size=async(account,key)=>{
      if(!interrupted){interrupted=true;await deleteRecord(admin,account,'request',r.id,'Test',r.id,new Date().toISOString());}
      return size(account,key);
    };
    await expect(viaLink?f.service.readSignedFile(r.id,token,'sealed'):f.service.readFile(f.caller,r.id,'sealed'))
      .rejects.toMatchObject({code:viaLink?'link_invalid':'not_found'});
    expect(interrupted).toBe(true);
  }finally{f.db.blobs.size=size;await admin.end();await f.db.close();}
});
