import { expect, it } from 'vitest';
import pg from 'pg';
import { databaseUrl } from '../store/__tests__/database.js';
import { integration } from './integration-fixture.js';
import { SENDER_CONFIRMATION, SignatureRequestSchema } from '../contract/index.js';

it.skipIf(!databaseUrl)('seed 103 case 833 creates a placed draft and can replay after a serialization failure', async()=>{
  const f=await integration();
  const admin=new pg.Client({connectionString:f.db.adminUrl});
  try{
    const service=await f.start(false);const {client,apiKey}=await f.account(service);
    const document=await client.uploadPdf(f.bytes,'test.pdf');
    const body={documentId:document.id,title:'Title',message:'Hello',senderName:'Sender',expiresInDays:5,metadata:{a:'b'},
      signers:[{key:'one',name:'Signer',email:'signer@example.com',order:1}],placement:{mode:'fields',fields:[{signer:'one',type:'signature',page:1,x:40,y:60,width:160,height:50}]},send:false,
      senderConfirmation:{version:SENDER_CONFIRMATION.version,accepted:true,confirmedBy:'Sender'}};
    const call=()=>fetch(f.config.baseUrl+'/v1/signature-requests',{method:'POST',headers:{authorization:'Bearer '+apiKey,'content-type':'application/json','idempotency-key':'case-833'},body:JSON.stringify(body)});
    await admin.connect();
    await admin.query(`CREATE FUNCTION esign.simulate_retry() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Trial serialization failure' USING ERRCODE='40001'; END $$;
      CREATE TRIGGER simulate_retry BEFORE INSERT ON esign.requests FOR EACH ROW EXECUTE FUNCTION esign.simulate_retry()`);
    const unavailable=await call();expect(unavailable.status).toBe(503);expect(unavailable.headers.get('retry-after')).toBeTruthy();expect(await unavailable.json()).toMatchObject({error:{code:'unavailable'}});
    await admin.query('DROP TRIGGER simulate_retry ON esign.requests');
    const response=await call();expect(response.status).toBe(201);const record=SignatureRequestSchema.parse(await response.json());expect(record.status).toBe('draft');
    const replay=await call();expect(replay.status).toBe(201);expect(await replay.json()).toEqual(record);
    expect((await admin.query('SELECT count(*)::int AS count FROM esign.requests')).rows[0].count).toBe(1);
  }finally{await admin.end();await f.close();}
},30_000);
