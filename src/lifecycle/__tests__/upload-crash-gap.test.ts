import {expect,it} from 'vitest';
import pg from 'pg';
import {databaseUrl} from '../../store/__tests__/database.js';
import {fixture} from './fixture.js';

it.skipIf(!databaseUrl)('seed 1105: metadata interruption cannot strand uploaded file bytes',async()=>{
  const f=await fixture();
  const admin=new pg.Client({connectionString:f.db.adminUrl});
  await admin.connect();
  try{
    const count=async()=>Number((await admin.query('SELECT count(*) FROM esign.blobs WHERE account_id=$1',[f.caller.accountId])).rows[0].count);
    const prior=await count();
    await admin.query(`
      CREATE FUNCTION esign.interrupt_document() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Interrupted metadata'; END $$;
      CREATE TRIGGER interrupt_document BEFORE INSERT ON esign.documents FOR EACH ROW EXECUTE FUNCTION esign.interrupt_document();
    `);
    await expect(f.service.uploadDocument(f.caller,{filename:'interrupted.pdf',bytes:Buffer.from('PDF')})).rejects.toThrow();
    expect(await count()).toBe(prior);
  }finally{await admin.end();await f.db.close();}
});
