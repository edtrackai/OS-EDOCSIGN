import { expect,it } from 'vitest';
import pg from 'pg';
import { databaseUrl } from '../store/__tests__/database.js';
import { integration,until } from './integration-fixture.js';
import { completed,emailed,operator } from './round-two-fixture.js';
import { signFromLink,verifyWebhook } from '../../examples/outside-client/client.mjs';

it.skipIf(!databaseUrl)('reports permanent finishing failure once, retries it after restart or ends it by operator command',async()=>{
  const f=await integration();const admin=new pg.Client({connectionString:f.db.adminUrl});
  try{
    let service=await f.start();const {client,accountId}=await f.account(service);
    const endpoint=await client.addWebhook('https://example.com/hook',['request.completion_failed','request.completed']);
    await admin.connect();
    for(const action of ['retry','end'] as const){
      const email=`${action}@example.com`;
      const request=await f.request(client,email);const link=await emailed(f,email,'sign');
      await f.stop(service);service=await f.start(false);
      await signFromLink(link);await f.stop(service);
      const key=request.documentId+'.presented';
      const saved=(await admin.query('SELECT bytes FROM esign.blobs WHERE account_id=$1 AND id=$2',[accountId,key])).rows[0].bytes as Buffer;
      // Simulate the last retry encountering a corrupt stored file. The real worker records the failure.
      await admin.query('UPDATE esign.blobs SET bytes=$3 WHERE account_id=$1 AND id=$2',[accountId,key,Buffer.from('broken')]);
      await admin.query("UPDATE esign.jobs SET tries=7 WHERE account_id=$1 AND data->>'requestId'=$2 AND data->>'kind'='finalise_request'",[accountId,request.id]);
      service=await f.start();
      await until(async()=> (await client.getRequest(request.id)).problem==='completion_failed'?true:undefined);
      const failureEvents=()=>f.deliveries.map(item=>verifyWebhook({secret:endpoint.secret,...item})).filter(e=>e.data.requestId===request.id&&e.type==='request.completion_failed');
      await until(()=>failureEvents().length===1?true:undefined);
      await f.stop(service);
      await admin.query('UPDATE esign.blobs SET bytes=$3 WHERE account_id=$1 AND id=$2',[accountId,key,saved]);
      service=await f.start(false);
      expect((await client.getRequest(request.id)).problem).toBe('completion_failed');
      if(action==='retry'){
        await operator(f,'retry-failed');await f.stop(service);service=await f.start();
        expect((await completed(client,request.id)).problem).toBeNull();
        await until(()=>f.deliveries.some(item=>{const event=verifyWebhook({secret:endpoint.secret,...item});return event.data.requestId===request.id&&event.type==='request.completed';})?true:undefined);
      }else{
        await operator(f,'end-failed',accountId,request.id,'Test failure ending');
        expect(await client.getRequest(request.id)).toMatchObject({status:'voided',problem:null});
        await f.stop(service);service=await f.start();
      }
      expect(failureEvents()).toHaveLength(1);
      expect((await client.evidence(request.id)).filter(e=>e.type==='completion_failed')).toHaveLength(1);
    }
  }finally{await admin.end();await f.close();}
},55_000);
