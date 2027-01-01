import {expect,it} from 'vitest';
import pg from 'pg';
import {databaseUrl} from '../../store/__tests__/database.js';
import {fixture} from './fixture.js';

it.skipIf(!databaseUrl)('seed 1110: the atomic upload result survives a lost HTTP answer',async()=>{
  const f=await fixture();
  const admin=new pg.Client({connectionString:f.db.adminUrl});
  await admin.connect();
  try{
    const answer={key:'http:upload-answer-gap',fingerprint:'fingerprint',status:201,owner:'first-owner'};
    const input={filename:'upload-answer-gap.pdf',bytes:Buffer.from('PDF')};
    await f.db.store.forAccount(f.caller.accountId,tx=>tx.beginIdempotent(answer.key,answer.fingerprint,new Date().toISOString(),answer.owner));
    const first=await f.service.uploadDocument(f.caller,input,answer);
    // The HTTP worker may stop here, before receiving or forwarding the successful response.
    const prior=await f.db.store.forAccount(f.caller.accountId,tx=>tx.beginIdempotent(answer.key,answer.fingerprint,'2099-01-01T00:00:00Z'));
    expect(prior?.response).toEqual({status:201,body:first});
    const second=await f.service.uploadDocument(f.caller,input,answer);
    expect(second).toEqual(first);
    await f.db.store.forAccount(f.caller.accountId,tx=>tx.abandonIdempotent(answer.key,answer.owner));
    expect((await f.db.store.forAccount(f.caller.accountId,tx=>tx.beginIdempotent(answer.key,answer.fingerprint,new Date().toISOString(),answer.owner)))?.response?.body).toEqual(first);
    expect((await admin.query("SELECT count(*)::int AS n FROM esign.documents WHERE account_id=$1 AND data->>'filename'=$2",[f.caller.accountId,input.filename])).rows[0].n).toBe(1);
  }finally{await admin.end();await f.db.close();}
});
