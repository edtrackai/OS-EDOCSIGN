import pg from 'pg';
import { expect,test } from 'vitest';
import { integration,freePort } from '../../__tests__/integration-fixture.js';
import { databaseUrl } from '../../store/__tests__/database.js';
import { createHash } from 'node:crypto';
import { createClient } from '../../../examples/outside-client/client.mjs';

test.skipIf(!databaseUrl)('each interrupted upload write rolls back and retries return one document',async()=>{
  const f=await integration();
  const admin=new pg.Client({connectionString:f.db.adminUrl});
  await admin.connect();
  try{
    const first=await f.start(false);
    const port=await freePort();
    await f.start(false,port);
    const {client,apiKey}=await f.account(first);
    const other=createClient({baseUrl:'http://127.0.0.1:'+port,apiKey});
    const points=[
      ['idempotency','INSERT','true'],
      ['idempotency','UPDATE',"NEW.data->'response' <> 'null'::jsonb"],
      ['blobs','INSERT',"NEW.id NOT LIKE '%.presented'"],
      ['blobs','INSERT',"NEW.id LIKE '%.presented'"],
      ['documents','INSERT','true'],
    ] as const;
    await admin.query("CREATE FUNCTION esign.interrupt_upload() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_terminate_backend(pg_backend_pid()); RETURN NEW; END $$");
    async function counts(documents:number){
      const result=await admin.query('SELECT (SELECT count(*)::int FROM esign.documents) AS documents,(SELECT count(*)::int FROM esign.blobs) AS blobs');
      expect(result.rows[0]).toEqual({documents,blobs:documents*2});
    }
    for(const [index,[table,event,condition]] of points.entries()){
      await admin.query(`CREATE TRIGGER interrupt_upload AFTER ${event} ON esign.${table} FOR EACH ROW WHEN (${condition}) EXECUTE FUNCTION esign.interrupt_upload()`);
      const key='interruption-'+index;
      await expect(client.uploadPdf(f.bytes,'test.pdf',key)).rejects.toBeDefined();
      await admin.query(`DROP TRIGGER interrupt_upload ON esign.${table}`);
      await counts(index);
      const result=await other.uploadPdf(f.bytes,'test.pdf',key);
      expect(await client.uploadPdf(f.bytes,'test.pdf',key)).toEqual(result);
      await admin.query("UPDATE esign.idempotency SET started=started-interval '11 minutes' WHERE id=$1",['http:'+key]);
      expect(await other.uploadPdf(f.bytes,'test.pdf',key)).toEqual(result);
      await counts(index+1);
    }
    const account=(await first.keys.authenticate(apiKey))!.accountId;
    const sha=(value:Uint8Array|string)=>createHash('sha256').update(value).digest('hex');
    const fingerprint=sha(JSON.stringify(['POST','/v1/documents',{filename:'test.pdf',hash:sha(f.bytes)}]));
    await f.db.store.forAccount(account,tx=>tx.beginIdempotent('http:takeover-write',fingerprint,new Date(Date.now()-660_000).toISOString(),'expired-owner'));
    await admin.query("CREATE TRIGGER interrupt_upload AFTER UPDATE ON esign.idempotency FOR EACH ROW WHEN (NEW.data->'response' = 'null'::jsonb) EXECUTE FUNCTION esign.interrupt_upload()");
    await expect(client.uploadPdf(f.bytes,'test.pdf','takeover-write')).rejects.toBeDefined();
    await admin.query('DROP TRIGGER interrupt_upload ON esign.idempotency');
    await counts(points.length);
    const takenOver=await other.uploadPdf(f.bytes,'test.pdf','takeover-write');
    expect(await client.uploadPdf(f.bytes,'test.pdf','takeover-write')).toEqual(takenOver);
    await admin.query("UPDATE esign.idempotency SET started=started-interval '11 minutes' WHERE id='http:takeover-write'");
    expect(await other.uploadPdf(f.bytes,'test.pdf','takeover-write')).toEqual(takenOver);
    await counts(points.length+1);
    // Failure to free a reservation must leave the previous transaction rolled back.
    await admin.query('CREATE TRIGGER interrupt_document AFTER INSERT ON esign.documents FOR EACH ROW EXECUTE FUNCTION esign.interrupt_upload()');
    await admin.query('CREATE TRIGGER interrupt_abandon AFTER DELETE ON esign.idempotency FOR EACH ROW EXECUTE FUNCTION esign.interrupt_upload()');
    await expect(client.uploadPdf(f.bytes,'test.pdf','abandon-write')).rejects.toBeDefined();
    await admin.query('DROP TRIGGER interrupt_document ON esign.documents');
    await admin.query('DROP TRIGGER interrupt_abandon ON esign.idempotency');
    await counts(points.length+1);
    await expect(other.uploadPdf(f.bytes,'test.pdf','abandon-write')).rejects.toMatchObject({code:'idempotency_in_progress'});
    await admin.query("UPDATE esign.idempotency SET started=started-interval '11 minutes' WHERE id='http:abandon-write'");
    const recovered=await other.uploadPdf(f.bytes,'test.pdf','abandon-write');
    expect(await client.uploadPdf(f.bytes,'test.pdf','abandon-write')).toEqual(recovered);
    await counts(points.length+2);
    const simultaneous=await Promise.allSettled([client.uploadPdf(f.bytes,'test.pdf','simultaneous'),other.uploadPdf(f.bytes,'test.pdf','simultaneous')]);
    expect(simultaneous.some(result=>result.status==='fulfilled')).toBe(true);
    const replay=await client.uploadPdf(f.bytes,'test.pdf','simultaneous');
    for(const result of simultaneous)if(result.status==='fulfilled')expect(result.value).toEqual(replay);
    await counts(points.length+3);
  }finally{await admin.end();await f.close();}
},55_000);
