import pg from 'pg';
import { expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { integration, until } from './integration-fixture.js';
import { databaseUrl } from '../store/__tests__/database.js';
import { deleteRecord } from '../store/index.js';
import { SENDER_CONFIRMATION } from '../contract/index.js';
import { signFromLink } from '../../examples/outside-client/client.mjs';

it.skipIf(!databaseUrl)('two uploads, draft creation, sending, signing and deletion can overlap in one account',async()=>{
  const f=await integration();
  const admin=new pg.Client({connectionString:f.db.adminUrl});
  const deleter=new pg.Client({connectionString:f.db.adminUrl});
  const tasks:Promise<unknown>[]=[];
  const track=<T>(task:Promise<T>)=>{tasks.push(task);void task.catch(()=>{});return task;};
  await admin.connect();await deleter.connect();
  try{
    const service=await f.start();
    const {client,accountId}=await f.account(service);
    const original=await client.uploadPdf(f.bytes,'original.pdf');
    const unused=await client.uploadPdf(f.bytes,'unused.pdf');
    const input=(email:string,send:boolean)=>({
      documentId:original.id,title:'Agreement',senderName:'Sender',send,
      signers:[{key:'one',name:'Signer',email,order:1}],
      senderConfirmation:{version:SENDER_CONFIRMATION.version,accepted:true as const,confirmedBy:'Sender'},
    });
    const signing=await client.createRequest(input('signer@example.com',true),randomUUID());
    const draft=await client.createRequest(input('draft@example.com',false),randomUUID());
    const link=await until(()=>f.mailbox('signer@example.com'));
    await admin.query('BEGIN');
    await admin.query('LOCK TABLE esign.documents IN SHARE MODE');
    const first=track(client.uploadPdf(f.bytes,'first.pdf',randomUUID()));
    const waiting=(pattern:string)=>vi.waitFor(async()=>{
      await admin.query('SELECT pg_stat_clear_snapshot()');
      const result=await admin.query("SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND usename=$1 AND wait_event_type='Lock' AND query LIKE $2",[f.db.role,pattern]);
      expect(result.rowCount).toBeGreaterThan(0);
    },{timeout:2000,interval:20});
    try{
      await waiting('INSERT INTO esign.documents%');
      const second=track(client.uploadPdf(f.bytes,'second.pdf',randomUUID()));
      await waiting('%pg_advisory_xact_lock(hashtextextended(%esign.blob:%');
      const newDraft=track(client.createRequest(input('new-draft@example.com',false),randomUUID()));
      const newSent=track(client.createRequest(input('new-sent@example.com',true),randomUUID()));
      const send=track(client.sendRequest(draft.id));
      const sign=track(signFromLink(link));
      const erase=track(deleteRecord(deleter,accountId,'document',unused.id,'Test',unused.id,new Date().toISOString()));
      await waiting('%pg_advisory_xact_lock_shared%');
      await sign;
      await admin.query('ROLLBACK');
      const [a,b,d,s,sent]=await Promise.all([first,second,newDraft,newSent,send,erase]);
      expect(a.id).not.toBe(b.id);
      expect(d.status).toBe('draft');
      expect(s.status).toBe('in_progress');
      expect(sent.status).toBe('in_progress');
      await until(async()=>{const r=await client.getRequest(signing.id);return r.status==='completed'?r:undefined;});
      await expect(client.getDocument(unused.id)).rejects.toMatchObject({code:'not_found'});
    }finally{await admin.query('ROLLBACK');}
  }finally{await admin.query('ROLLBACK');await Promise.allSettled(tasks);await deleter.end();await admin.end();await f.close();}
},30_000);

it.skipIf(!databaseUrl)('an upload that remains blocked causes a bounded admission timeout and allows recovery',async()=>{
  const f=await integration();
  const admin=new pg.Client({connectionString:f.db.adminUrl});
  let upload:Promise<unknown>|undefined;
  await admin.connect();
  try{
    const service=await f.start(false);
    const {client,apiKey}=await f.account(service);
    const original=await client.uploadPdf(f.bytes,'original.pdf');
    const key=randomUUID();
    const create=()=>fetch(f.config.baseUrl+'/v1/signature-requests',{
      method:'POST',headers:{authorization:'Bearer '+apiKey,'content-type':'application/json','idempotency-key':key},
      body:JSON.stringify({documentId:original.id,title:'Agreement',senderName:'Sender',send:false,
        signers:[{key:'one',name:'Signer',email:'signer@example.com',order:1}],
        senderConfirmation:{version:SENDER_CONFIRMATION.version,accepted:true,confirmedBy:'Sender'}}),
    });
    await admin.query('BEGIN');
    await admin.query('LOCK TABLE esign.documents IN SHARE MODE');
    upload=client.uploadPdf(f.bytes,'blocked.pdf',randomUUID());
    void upload.catch(()=>{});
    try{
      await vi.waitFor(async()=>{
        await admin.query('SELECT pg_stat_clear_snapshot()');
        const result=await admin.query("SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND usename=$1 AND wait_event_type='Lock' AND query LIKE 'INSERT INTO esign.documents%'",[f.db.role]);
        expect(result.rowCount).toBe(1);
      },{timeout:2000,interval:20});
      const started=performance.now();
      const response=await create();
      expect(response.status).toBe(503);
      expect(response.headers.get('retry-after')).toBeTruthy();
      expect(await response.json()).toMatchObject({error:{code:'unavailable'}});
      expect(performance.now()-started).toBeGreaterThanOrEqual(2800);
      expect(performance.now()-started).toBeLessThan(7000);
    }finally{await admin.query('ROLLBACK');}
    await upload;
    expect((await create()).status).toBe(201);
  }finally{await admin.query('ROLLBACK');await Promise.allSettled(upload?[upload]:[]);await admin.end();await f.close();}
},20_000);
