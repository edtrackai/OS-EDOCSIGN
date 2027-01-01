import {expect,it} from 'vitest';
import pg from 'pg';
import {databaseUrl} from '../../store/__tests__/database.js';
import {fixture,origin} from './fixture.js';
import {SIGNER_CONSENT_VERSION} from '../../contract/index.js';

it.skipIf(!databaseUrl)('seed 12508: a replaced link cannot leave behind a drawing',async()=>{
  const f=await fixture();
  const admin=new pg.Client({connectionString:f.db.adminUrl});await admin.connect();
  try{
    const r=await f.create([1]);await f.invite();const t=f.token(0);
    await f.open(r.id,t);
    let entered!:()=>void,release!:()=>void;
    const started=new Promise<void>(resolve=>{entered=resolve;});
    const hold=new Promise<void>(resolve=>{release=resolve;});
    f.blockImage(async()=>{entered();await hold;});
    const submitting=f.service.submitSignature(r.id,t,{signature:{method:'drawn',imagePng:'data:image/png;base64,AAAA'},consent:{version:SIGNER_CONSENT_VERSION,accepted:true},documentSha256:f.doc.presentedSha256,printedDate:'2026-01-01 UTC'},origin);
    const rejected=expect(submitting).rejects.toMatchObject({code:'link_invalid'});
    await started;
    try{f.advance(60000);await f.service.resendRequest(f.caller,r.id,origin);}finally{release();}
    await rejected;
    expect((await admin.query('SELECT count(*)::int AS n FROM esign.blobs WHERE starts_with(id,$1)',[r.signers[0]!.id+'-'])).rows[0].n).toBe(0);
  }finally{await admin.end();await f.db.close();}
});

it.skipIf(!databaseUrl)('seed 12508: partial finalisation failure leaves no unreferenced final files',async()=>{
  const f=await fixture();
  const admin=new pg.Client({connectionString:f.db.adminUrl});await admin.connect();
  try{
    const r=await f.create([1]);await f.invite();await f.sign(r.id,f.token(0));
    f.failBlob('.certificate');
    await expect(f.finalise(r.id)).rejects.toThrow();
    expect((await admin.query('SELECT count(*)::int AS n FROM esign.blobs WHERE starts_with(id,$1)',[r.id+'.'])).rows[0].n).toBe(0);
    await f.finalise(r.id);
    expect((await admin.query('SELECT count(*)::int AS n FROM esign.blobs WHERE starts_with(id,$1)',[r.id+'.'])).rows[0].n).toBe(2);
  }finally{await admin.end();await f.db.close();}
});
