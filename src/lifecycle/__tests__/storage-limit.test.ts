import { expect,it } from 'vitest';
import { databaseUrl } from '../../store/__tests__/database.js';
import { fixture } from './fixture.js';

it.skipIf(!databaseUrl)('concurrent uploads cannot exceed the account limit',async()=>{
  const f=await fixture(12);
  try{
    const uploads=await Promise.allSettled([1,2].map(()=>f.service.uploadDocument(f.caller,{filename:'new.pdf',bytes:Buffer.from('PDF')})));
    expect(uploads.filter(r=>r.status==='fulfilled')).toHaveLength(1);
    const rejected=uploads.find(r=>r.status==='rejected') as PromiseRejectedResult;
    expect(rejected.reason).toMatchObject({code:'storage_limit',status:507});
    await expect(f.service.uploadDocument(f.caller,{filename:'more.pdf',bytes:Buffer.from('PDF')})).rejects.toMatchObject({code:'storage_limit'});
  }finally{await f.db.close();}
});
