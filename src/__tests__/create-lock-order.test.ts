import { expect, it } from 'vitest';
import pg from 'pg';
import { databaseUrl } from '../store/__tests__/database.js';
import { integration, until } from './integration-fixture.js';
import { SENDER_CONFIRMATION, SignatureRequestSchema } from '../contract/index.js';

it.skipIf(!databaseUrl)('a sent request and a draft take the reservation and document locks in the same order',async()=>{
  const f=await integration();
  const admin=new pg.Client({connectionString:f.db.adminUrl});
  try{
    const service=await f.start(false);const {client,accountId,apiKey}=await f.account(service);
    const doc=await client.uploadPdf(f.bytes,'test.pdf');
    const body={documentId:doc.id,title:'Title',message:'Hello',senderName:'Sender',expiresInDays:5,metadata:{a:'b'},
      signers:[{key:'one',name:'Signer',email:'signer@example.com',order:1}],placement:{mode:'fields',fields:[{signer:'one',type:'signature',page:1,x:40,y:60,width:160,height:50}]},
      senderConfirmation:{version:SENDER_CONFIRMATION.version,accepted:true,confirmedBy:'Sender'}};
    const call=(send:boolean)=>fetch(f.config.baseUrl+'/v1/signature-requests',{method:'POST',headers:{authorization:'Bearer '+apiKey,'content-type':'application/json','idempotency-key':send?'sent-case':'draft-case'},body:JSON.stringify({...body,send})});
    await admin.connect();await admin.query('BEGIN');
    await admin.query("SELECT pg_advisory_xact_lock(hashtextextended('esign.document:' || $1 || '.' || $2,0))",[accountId,doc.id]);
    const waiters=async(count:number)=>until(async()=>{
      await admin.query('SELECT pg_stat_clear_snapshot()');
      const {rows}=await admin.query(`SELECT count(*)::int AS n FROM pg_stat_activity
        WHERE datname=current_database() AND application_name='integration-service' AND wait_event_type='Lock'
          AND (query LIKE '%esign.document:%' OR query LIKE '%esign.reservation:%')`);
      return rows[0].n>=count?true:undefined;
    });
    const sent=call(true);
    let draft:Promise<Response>|undefined;
    try{await waiters(1);draft=call(false);await waiters(2);}finally{await admin.query('ROLLBACK');}
    const results=await Promise.all([sent,draft!]);
    expect(results.map(r=>r.status)).toEqual([201,201]);
    const [first,second]=await Promise.all(results.map(async r=>SignatureRequestSchema.parse(await r.json())));
    expect(first!.status).toBe('in_progress');expect(second!.status).toBe('draft');expect(first!.id).not.toBe(second!.id);
  }finally{await admin.end();await f.close();}
},30_000);
