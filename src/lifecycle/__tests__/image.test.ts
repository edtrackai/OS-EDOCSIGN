import {expect,it} from 'vitest';
import {databaseUrl} from '../../store/__tests__/database.js';
import {SIGNER_CONSENT_VERSION} from '../../contract/index.js';
import {fixture,origin} from './fixture.js';

it.skipIf(!databaseUrl)('rejects invalid drawn images before accepting a signature',async()=>{
  const f=await fixture();
  try{
    const r=await f.create([1]);
    await f.invite();
    await f.open(r.id,f.token(0));
    f.rejectImage();
    await expect(f.service.submitSignature(r.id,f.token(0),{signature:{method:'drawn',imagePng:'data:image/png;base64,AAAA'},consent:{version:SIGNER_CONSENT_VERSION,accepted:true},documentSha256:f.doc.sha256,printedDate:'2026-01-01 UTC'},origin)).rejects.toMatchObject({code:'invalid_request'});
    expect((await f.service.getRequest(f.caller,r.id)).status).toBe('in_progress');
    await f.sign(r.id,f.token(0));
  }finally{await f.db.close();}
});

it.skipIf(!databaseUrl)('slow image validation permits another signature and voiding, then refuses the old link',async()=>{
  const f=await fixture();
  try{
    const r=await f.create([1,1]);
    await f.invite();
    let entered!:()=>void,release!:()=>void;
    const started=new Promise<void>(resolve=>{entered=resolve;});
    const hold=new Promise<void>(resolve=>{release=resolve;});
    f.blockImage(async()=>{entered();await hold;});
    await f.open(r.id,f.token(0));
    const drawing=f.service.submitSignature(r.id,f.token(0),{
      signature:{method:'drawn',imagePng:'data:image/png;base64,AAAA'},
      consent:{version:SIGNER_CONSENT_VERSION,accepted:true},documentSha256:f.doc.sha256,printedDate:'2026-01-01 UTC',
    },origin);
    const rejected=expect(drawing).rejects.toMatchObject({code:'link_invalid'});
    await started;
    try {
      await f.sign(r.id,f.token(1));
      await f.service.voidRequest(f.caller,r.id,'Cancelled',origin);
    } finally {release();}
    await rejected;
    const current=await f.service.getRequest(f.caller,r.id);
    expect(current.status).toBe('voided');
    expect(current.signers.filter(s=>s.status==='signed')).toHaveLength(1);
    const events=await f.service.listEvidence(f.caller,r.id);
    expect(events.filter(e=>e.type==='signed')).toHaveLength(1);
    expect(events.find(e=>e.type==='signed')?.signature?.method).toBe('typed');
  }finally{await f.db.close();}
});

it.skipIf(!databaseUrl)('rechecks replaced links after slow image validation',async()=>{
  const f=await fixture();
  try{
    const r=await f.create([1]);
    await f.invite();
    let entered!:()=>void,release!:()=>void;
    const started=new Promise<void>(resolve=>{entered=resolve;});
    const hold=new Promise<void>(resolve=>{release=resolve;});
    f.blockImage(async()=>{entered();await hold;});
    await f.open(r.id,f.token(0));
    const drawing=f.service.submitSignature(r.id,f.token(0),{
      signature:{method:'drawn',imagePng:'data:image/png;base64,AAAA'},
      consent:{version:SIGNER_CONSENT_VERSION,accepted:true},documentSha256:f.doc.sha256,printedDate:'2026-01-01 UTC',
    },origin);
    const rejected=expect(drawing).rejects.toMatchObject({code:'link_invalid'});
    await started;
    try {f.advance(60000);await f.service.resendRequest(f.caller,r.id,origin);} finally {release();}
    await rejected;
    expect((await f.service.getRequest(f.caller,r.id)).signers[0]?.status).toBe('invited');
    expect((await f.service.listEvidence(f.caller,r.id)).filter(e=>e.type==='signed')).toEqual([]);
  }finally{await f.db.close();}
});
