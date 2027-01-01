import {expect,it} from 'vitest';
import pg from 'pg';
import {databaseUrl} from '../../store/__tests__/database.js';
import {deleteRecord} from '../../store/index.js';
import {fixture,origin} from './fixture.js';

it.skipIf(!databaseUrl)('a request erased between the two evidence reads is not found',async()=>{
  const f=await fixture();const original=f.db.store.forAccount.bind(f.db.store);const admin=new pg.Client({connectionString:f.db.adminUrl});
  try{
    await admin.connect();const r=await f.create([1],false);await f.service.voidRequest(f.caller,r.id,'Cancelled',origin);
    let interrupted=false;
    f.db.store.forAccount=(account,work)=>original(account,tx=>work({...tx,async listEvidence(id){
      if(!interrupted&&id===r.id){interrupted=true;await deleteRecord(admin,account,'request',id,'Test',id,new Date().toISOString());}
      return tx.listEvidence(id);
    }}));
    await expect(f.service.listEvidence(f.caller,r.id)).rejects.toMatchObject({code:'not_found'});expect(interrupted).toBe(true);
  }finally{f.db.store.forAccount=original;await admin.end();await f.db.close();}
});
