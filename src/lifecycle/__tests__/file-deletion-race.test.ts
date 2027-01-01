import {expect,it} from 'vitest';
import pg from 'pg';
import {databaseUrl} from '../../store/__tests__/database.js';
import {deleteRecord} from '../../store/index.js';
import {fixture,origin} from './fixture.js';

it.skipIf(!databaseUrl)('a request erased before resolving its original file is not found',async()=>{
  const f=await fixture();const original=f.db.store.forAccount.bind(f.db.store);const admin=new pg.Client({connectionString:f.db.adminUrl});
  try{
    await admin.connect();const r=await f.create([1],false);await f.service.voidRequest(f.caller,r.id,'Cancelled',origin);
    let interrupted=false;
    f.db.store.forAccount=async(account,work)=>{
      const result=await original(account,work);
      if(!interrupted&&result&&typeof result==='object'&&'request' in result){
        interrupted=true;await deleteRecord(admin,account,'request',r.id,'Test',r.id,new Date().toISOString());
      }
      return result;
    };
    await expect(f.service.readFile(f.caller,r.id,'original')).rejects.toMatchObject({code:'not_found'});expect(interrupted).toBe(true);
  }finally{f.db.store.forAccount=original;await admin.end();await f.db.close();}
});
