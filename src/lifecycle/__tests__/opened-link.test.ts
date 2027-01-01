import {expect,it} from 'vitest';
import {databaseUrl} from '../../store/__tests__/database.js';
import {SIGNER_CONSENT_VERSION} from '../../contract/index.js';
import {fixture,origin} from './fixture.js';

it.skipIf(!databaseUrl)('seed 1104: signatures require an opened link with recorded consent',async()=>{
  const f=await fixture();
  try{
    const r=await f.create([1]);
    await f.invite();
    await expect(f.service.submitSignature(r.id,f.token(0),{signature:{method:'typed',typedName:'Signer'},consent:{version:SIGNER_CONSENT_VERSION,accepted:true},documentSha256:f.doc.presentedSha256,printedDate:'2026-01-01 UTC'},origin)).rejects.toMatchObject({code:'document_not_opened'});
    await f.sign(r.id,f.token(0));
    const evidence=await f.service.listEvidence(f.caller,r.id);
    expect(evidence.findIndex(e=>e.type==='document_delivered')).toBeLessThan(evidence.findIndex(e=>e.type==='signed'));
    expect(evidence.find(e=>e.type==='signed')?.statement).not.toBeNull();
  }finally{await f.db.close();}
});
