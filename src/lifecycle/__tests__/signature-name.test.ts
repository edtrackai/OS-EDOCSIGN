import {expect,it} from 'vitest';
import {databaseUrl} from '../../store/__tests__/database.js';
import {fixture,origin} from './fixture.js';
import {SIGNER_CONSENT_VERSION,nameDifferenceStatement,type SubmitSignatureInput} from '../../contract/index.js';
import {createHash} from 'node:crypto';

it.skipIf(!databaseUrl)('different typed names require confirmation and the original spelling is recorded',async()=>{
  const f=await fixture();
  try{
    const r=await f.create([1]);await f.invite();const t=f.token(0);
    const view=await f.open(r.id,t);
    expect(view.nameDifferenceStatement).toBe(nameDifferenceStatement('Signer 0'));
    const input:SubmitSignatureInput={signature:{method:'typed',typedName:'Different'},consent:{version:SIGNER_CONSENT_VERSION,accepted:true},documentSha256:f.doc.presentedSha256,printedDate:'2026-01-01 UTC'};
    await expect(f.service.submitSignature(r.id,t,input,origin)).rejects.toMatchObject({code:'typed_name_differs'});
    await f.service.submitSignature(r.id,t,{...input,signature:{method:'typed',typedName:'Different',nameDifferenceAccepted:true}},origin);
    expect((await f.service.listEvidence(f.caller,r.id)).find(e=>e.type==='signed')?.signature).toEqual({method:'typed',typedName:'Different',imageSha256:null,nameDifferenceStatement:view.nameDifferenceStatement});
  }finally{await f.db.close();}
});
it.skipIf(!databaseUrl)('drawn evidence hashes exact decoded PNG bytes',async()=>{
  const f=await fixture();
  try{
    const r=await f.create([1]);await f.invite();const t=f.token(0);
    await f.open(r.id,t);
    await f.service.submitSignature(r.id,t,{signature:{method:'drawn',imagePng:'data:image/png;base64,AAAA'},consent:{version:SIGNER_CONSENT_VERSION,accepted:true},documentSha256:f.doc.presentedSha256,printedDate:'2026-01-01 UTC'},origin);
    expect((await f.service.listEvidence(f.caller,r.id)).find(e=>e.type==='signed')?.signature).toEqual({method:'drawn',typedName:null,imageSha256:createHash('sha256').update(Buffer.from('AAAA','base64')).digest('hex'),nameDifferenceStatement:null});
  }finally{await f.db.close();}
});
