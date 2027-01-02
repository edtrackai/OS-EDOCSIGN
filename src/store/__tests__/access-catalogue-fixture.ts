import pg from 'pg';
import { database } from './database.js';

export const accounts=['catalogue-alpha','catalogue-beta'] as const;
export type Account=typeof accounts[number];
export const requestId=(account:string)=>account+'-request';
export const jobId=(account:string)=>account+'-job';
export const failedId=(account:string)=>account+'-failed';
const future='2099-01-01T00:00:00Z';
const past='2020-01-01T00:00:00Z';

export async function catalogueFixture(){
  const db=await database();
  const admin=new pg.Client({connectionString:db.adminUrl});
  await admin.connect();
  try{
    for(const a of accounts){
      const data={id:a,accountId:a};
      await admin.query('INSERT INTO esign.accounts VALUES($1,$1,$2)',[a,data]);
      await admin.query('INSERT INTO esign.keys VALUES($1,$2,$3)',[a,a+'-key',{...data,keyHash:a+'-hash'}]);
      await admin.query('INSERT INTO esign.documents VALUES($1,$2,$3)',[a,a+'-document',data]);
      await admin.query('INSERT INTO esign.requests VALUES($1,$2,$3)',[a,requestId(a),{...data,request:{id:requestId(a),status:'in_progress',expiresAt:future}}]);
      await admin.query('INSERT INTO esign.requests VALUES($1,$2,$3)',[a,a+'-expired',{...data,remindAt:past,request:{id:a+'-expired',status:'in_progress',expiresAt:past}}]);
      await admin.query('INSERT INTO esign.requests VALUES($1,$2,$3)',[a,a+'-outcome',{...data,request:{id:a+'-outcome',status:'voided'},signerSecrets:[{outcomeTokenHash:'fixture'}]}]);
      await admin.query('INSERT INTO esign.endpoints VALUES($1,$2,$3)',[a,a+'-endpoint',data]);
      await admin.query('INSERT INTO esign.evidence(account_id,id,request_id,data) VALUES($1,$2,$3,$4)',[a,a+'-evidence',requestId(a),data]);
      await admin.query("INSERT INTO esign.jobs(account_id,id,data,due) VALUES($1,$2,$3,now()-interval '1 minute')",[a,jobId(a),{kind:'invite_signer',accountId:a,requestId:requestId(a)}]);
      await admin.query("INSERT INTO esign.jobs(account_id,id,data,due,failed) VALUES($1,$2,$3,now(),true)",[a,failedId(a),{kind:'finalise_request',accountId:a,requestId:requestId(a)}]);
      await admin.query('INSERT INTO esign.idempotency(account_id,id,data,started) VALUES($1,$2,$3,$4),($1,$5,$3,now())',[a,'old',{fingerprint:a,response:null},past,'live']);
      await admin.query('INSERT INTO esign.blobs VALUES($1,$2,$3)',[a,a+'-blob',Buffer.from(a)]);
      await admin.query('INSERT INTO esign.email_allowances VALUES($1,$2,$3,1),($1,current_date,$3,1)',[a,'2020-01-01',a]);
      for(const [id,createdAt] of [[a+'-session',new Date().toISOString()],[a+'-old-session',past]])
        await admin.query('INSERT INTO esign.office_sessions VALUES($1,$2,$3)',[a,id,{...data,id,apiKeyId:a+'-key',createdAt,codeHash:id===a+'-session'?a+'-code':id,tokenHash:id===a+'-session'?a+'-token':null}]);
      // The same reference for both, as two products may have.
      await admin.query('INSERT INTO esign.customers VALUES($1,$2,$3)',[a,'customer-1',{customerId:a+'-customer'}]);
      await admin.query('INSERT INTO esign.looks VALUES($1,$2,$3,1,1)',[a,'#174a80',Buffer.from(a)]);
      await admin.query('INSERT INTO esign.templates VALUES($1,$2,$3)',[a,a+'-template',{...data,reference:'shared'}]);
      await admin.query('INSERT INTO esign.template_versions VALUES($1,$2,1,$3)',[a,a+'-template',data]);
      // The same person in both companies, and one who was removed.
      await admin.query('INSERT INTO esign.members VALUES($1,$2,$3),($1,$4,$5)',[a,a+'-member',{...data,id:a+'-member',email:'shared@example.com',name:'Ada',role:'manager',removedAt:null},
        a+'-removed',{...data,id:a+'-removed',email:'shared@example.com',name:'Ada',role:'manager',removedAt:past}]);
      for(const [id,createdAt] of [['-new',new Date().toISOString()],['-old',past]]){
        await admin.query('INSERT INTO esign.sign_in_codes VALUES($1,$2,$3)',[a,a+id+'-code',{...data,codeHash:a+id+'-hash',createdAt}]);
        await admin.query('INSERT INTO esign.sign_ins VALUES($1,$2,$3)',[a,a+id+'-sign-in',{...data,tokenHash:a+id+'-token',createdAt}]);
      }
      await admin.query('INSERT INTO esign.passkeys VALUES($1,$2,$3)',[a,a+'-passkey',{...data,credentialId:a+'-credential'}]);
      await admin.query('INSERT INTO esign.member_changes(account_id,id,data) VALUES($1,$2,$3)',[a,a+'-change',data]);
      // One that goes on without a job, and two that nobody confirmed.
      for(const [id,state,createdAt] of [['-batch','running',past],['-new-batch','checked',new Date().toISOString()],['-old-batch','checked',past]]){
        await admin.query('INSERT INTO esign.batches VALUES($1,$2,$3)',[a,a+id,{...data,id:a+id,state,createdAt,confirmed:{apiKeyId:a+'-key',person:{id:a+'-member'}}}]);
        await admin.query('INSERT INTO esign.batch_rows(account_id,batch_id,row,changed_at,data) VALUES($1,$2,1,$3,$4)',[a,a+id,createdAt,data]);
      }
      await admin.query('INSERT INTO esign.deletions VALUES($1,$2,$3,now(),$4)',[a,'document',a+'-deletion','fixture']);
    }
    await admin.query("INSERT INTO esign.rate_limits VALUES('old',now()-interval '2 days',1),('live',now(),1)");
    return {db,admin,sql:db.sql,async close(){await admin.end();await db.close();}};
  }catch(error){await admin.end();await db.close();throw error;}
}
export async function asAccount<T>(client:pg.Client,account:string,work:()=>Promise<T>){
  await client.query('BEGIN');
  try{
    await client.query("SELECT set_config('esign.account_id',$1,true)",[account]);
    return await work();
  }finally{await client.query('ROLLBACK');}
}
