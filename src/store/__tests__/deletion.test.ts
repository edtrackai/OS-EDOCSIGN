import {expect,it} from 'vitest';
import pg from 'pg';
import {databaseUrl} from './database.js';
import {fixture,origin} from '../../lifecycle/__tests__/fixture.js';
import {deleteRecord} from '../index.js';

it.skipIf(!databaseUrl)('operator deletion requires confirmation, erases terminal records and frees unused documents',async()=>{
  const f=await fixture();
  const admin=new pg.Client({connectionString:f.db.adminUrl});await admin.connect();
  try{
    const r=await f.create([1]);await f.invite();await f.sign(r.id,f.token(0));await f.finalise(r.id);
    const now=new Date().toISOString();
    await expect(deleteRecord(admin,f.caller.accountId,'document',f.doc.id,'Test',f.doc.id,now)).rejects.toMatchObject({code:'invalid_state'});
    await expect(deleteRecord(admin,f.caller.accountId,'request',r.id,'Test','wrong',now)).rejects.toMatchObject({code:'invalid_request'});
    await deleteRecord(admin,f.caller.accountId,'request',r.id,'Test',r.id,now,true);
    await expect(f.service.getRequest(f.caller,r.id)).rejects.toMatchObject({code:'not_found'});
    expect((await admin.query('SELECT count(*)::int AS n FROM esign.evidence WHERE request_id=$1',[r.id])).rows[0].n).toBe(0);
    expect((await admin.query('SELECT count(*)::int AS n FROM esign.blobs WHERE starts_with(id,$1)',[r.id+'.'])).rows[0].n).toBe(0);
    await deleteRecord(admin,f.caller.accountId,'document',f.doc.id,'Test',f.doc.id,now);
    expect((await admin.query('SELECT count(*)::int AS n FROM esign.blobs')).rows[0].n).toBe(0);
    expect((await admin.query('SELECT count(*)::int AS n FROM esign.deletions')).rows[0].n).toBe(2);
  }finally{await admin.end();await f.db.close();}
});

it.skipIf(!databaseUrl)('erasing an ended request cannot strand a signature that was still being validated',async()=>{
  const f=await fixture();
  const admin=new pg.Client({connectionString:f.db.adminUrl});await admin.connect();
  try{
    const r=await f.create([1]);await f.invite();const t=f.token(0);
    await f.open(r.id,t);
    let entered!:()=>void,release!:()=>void;
    const started=new Promise<void>(r=>{entered=r;});
    const hold=new Promise<void>(r=>{release=r;});
    f.blockImage(async()=>{entered();await hold;});
    const submitting=f.service.submitSignature(r.id,t,{signature:{method:'drawn',imagePng:'data:image/png;base64,AAAA'},consent:{version:'2026-12-31.v1',accepted:true},documentSha256:f.doc.presentedSha256,printedDate:'2026-01-01 UTC'},origin);
    const rejected=expect(submitting).rejects.toMatchObject({code:'link_invalid'});
    await started;
    try{
      await f.service.voidRequest(f.caller,r.id,'Cancelled',origin);
      await deleteRecord(admin,f.caller.accountId,'request',r.id,'Test',r.id,new Date().toISOString(),true);
    }finally{release();}
    await rejected;
    expect((await admin.query('SELECT count(*)::int AS n FROM esign.blobs WHERE starts_with(id,$1)',[r.signers[0]!.id+'-'])).rows[0].n).toBe(0);
  }finally{await admin.end();await f.db.close();}
});
