import pg from 'pg';
import { expect,it } from 'vitest';
import { databaseUrl } from '../../store/__tests__/database.js';
import { databaseDownload } from './database-download-fixture.js';

it.skipIf(!databaseUrl)('a damaged file never arrives complete, and the failure is logged',async()=>{
  const d=await databaseDownload(2*1024*1024);
  try{
    const r=await d.create(false);
    const admin=new pg.Client({connectionString:d.f.db.adminUrl});
    await admin.connect();
    try{
      await admin.query('UPDATE esign.blobs SET bytes=set_byte(bytes,0,(get_byte(bytes,0)+1)%256) WHERE account_id=$1 AND id=$2',
        [d.caller.accountId,d.id+'.presented']);
    }finally{await admin.end();}
    const response=await fetch(d.f.config.baseUrl+'/v1/signature-requests/'+r.id+'/files/presented',{headers:{authorization:'Bearer '+d.account.apiKey}});
    expect(response.status).toBe(200);
    let received=0;
    const reader=response.body!.getReader();
    await expect((async()=>{for(;;){const part=await reader.read();if(part.done)break;received+=part.value.byteLength;}})()).rejects.toThrow();
    expect(received).toBeLessThan(d.size);
    expect(d.f.logs.some(line=>line.includes('unexpected_http_error')&&line.includes('internal_error'))).toBe(true);
  }finally{await d.f.close();}
});
