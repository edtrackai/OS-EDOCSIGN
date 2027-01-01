import { expect,it } from 'vitest';
import { databaseUrl } from '../../store/__tests__/database.js';
import { fixture } from './fixture.js';

it.skipIf(!databaseUrl)('simultaneous requests reserve the presented size plus one MiB and signer image allowance each',async()=>{
  const reservation=2.5*1024*1024+3;
  const f=await fixture(6+3*reservation);
  try{
    const results=await Promise.allSettled(Array.from({length:24},()=>f.create([1])));
    expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(3);
    for(const result of results)if(result.status==='rejected')expect(result.reason).toMatchObject({code:'storage_limit',status:507});
    expect((await f.service.listRequests(f.caller,{limit:100})).data).toHaveLength(3);
    await expect(f.service.uploadDocument(f.caller,{filename:'extra.pdf',bytes:Buffer.from('PDF')})).rejects.toMatchObject({code:'storage_limit'});
  }finally{await f.db.close();}
});
