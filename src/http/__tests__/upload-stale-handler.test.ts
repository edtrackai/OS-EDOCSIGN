import pg from 'pg';
import { expect,test,vi } from 'vitest';
import { integration,freePort } from '../../__tests__/integration-fixture.js';
import { databaseUrl } from '../../store/__tests__/database.js';
import { createClient } from '../../../examples/outside-client/client.mjs';
import * as pdfModule from '../../pdf/index.js';

test.skipIf(!databaseUrl)('a stale HTTP handler cannot save or free a newer upload',async()=>{
  const f=await integration();
  const admin=new pg.Client({connectionString:f.db.adminUrl});
  await admin.connect();
  const original=pdfModule.createPdfEngine;
  let inspect:(()=>Promise<void>)|undefined;
  const spy=vi.spyOn(pdfModule,'createPdfEngine').mockImplementation(()=>{
    const engine=original();
    return {...engine,async inspect(bytes){const gate=inspect;inspect=undefined;await gate?.();return engine.inspect(bytes);}};
  });
  const releases:(()=>void)[]=[];
  function hold(fail=false){
    let entered!:()=>void,release!:()=>void;
    const started=new Promise<void>(resolve=>{entered=resolve;});
    const gate=new Promise<void>(resolve=>{release=resolve;});
    releases.push(release);
    inspect=async()=>{entered();await gate;if(fail)throw new Error('Inspection interrupted');};
    return {started,release};
  }
  try{
    const first=await f.start(false);
    const port=await freePort();
    await f.start(false,port);
    const {apiKey,client}=await f.account(first);
    const other=createClient({baseUrl:'http://127.0.0.1:'+port,apiKey});
    for(const [index,fail] of [false,true].entries()){
      const key='stale-'+index;
      const old=hold(fail);
      const oldResponse=client.uploadPdf(f.bytes,'test.pdf',key);
      void oldResponse.catch(()=>{});
      await old.started;
      await admin.query("UPDATE esign.idempotency SET started=started-interval '11 minutes' WHERE id=$1",['http:'+key]);
      const replacement=hold();
      const newResponse=other.uploadPdf(f.bytes,'test.pdf',key);
      void newResponse.catch(()=>{});
      await replacement.started;
      old.release();
      await expect(oldResponse).rejects.toMatchObject({status:fail?500:409});
      await expect(client.uploadPdf(f.bytes,'test.pdf',key)).rejects.toMatchObject({code:'idempotency_in_progress'});
      replacement.release();
      const document=await newResponse;
      expect(await client.uploadPdf(f.bytes,'test.pdf',key)).toEqual(document);
      const counts=await admin.query('SELECT (SELECT count(*)::int FROM esign.documents) AS documents,(SELECT count(*)::int FROM esign.blobs) AS blobs');
      expect(counts.rows[0]).toEqual({documents:index+1,blobs:2*(index+1)});
    }
  }finally{releases.forEach(release=>release());await admin.end();await f.close();spy.mockRestore();}
},45_000);
