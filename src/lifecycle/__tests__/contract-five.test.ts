import {expect,it} from 'vitest';
import {databaseUrl} from '../../store/__tests__/database.js';
import {fixture,origin} from './fixture.js';
import {SIGNER_CONSENT_VERSION} from '../../contract/index.js';

it.skipIf(!databaseUrl)('newest signing link reports the recorded result after signing and cancellation',async()=>{
  const f=await fixture();
  try{
    const r=await f.create([1,2]);await f.invite();const old=f.token(0);
    f.advance(60000);await f.service.resendRequest(f.caller,r.id,origin);await f.invite();const t=f.token(1);
    await expect(f.service.signingOutcome(r.id,old)).rejects.toMatchObject({code:'link_invalid'});
    await f.sign(r.id,t);await f.service.voidRequest(f.caller,r.id,'Cancelled',origin);
    expect(await f.service.signingOutcome(r.id,t)).toMatchObject({signerStatus:'signed',requestStatus:'voided',endedAt:expect.any(String)});
    await expect(f.service.openSigning(r.id,t,origin)).rejects.toMatchObject({code:'link_invalid'});
  }finally{await f.db.close();}
});

it.skipIf(!databaseUrl)('two placement views cannot silently overwrite one another',async()=>{
  const f=await fixture();
  try{
    const r=await f.create([1],false);const session=await f.service.createPlacementSession(f.caller,r.id);
    const t=new URLSearchParams(new URL(session.url).hash.slice(1)).get('t')!;
    const a=await f.service.openPlacement(r.id,t),b=await f.service.openPlacement(r.id,t);
    const saved=await f.service.savePlacement(r.id,t,{revision:a.revision,placement:{mode:'signature_page'}});
    expect(saved.revision).toBe(a.revision+1);
    await expect(f.service.savePlacement(r.id,t,{revision:b.revision,placement:{mode:'signature_page'}})).rejects.toMatchObject({code:'placement_changed'});
    await f.service.replacePlacement(f.caller,r.id,{mode:'signature_page'});
    expect((await f.service.openPlacement(r.id,t)).revision).toBe(saved.revision+1);
  }finally{await f.db.close();}
});

it.skipIf(!databaseUrl)('date changes during drawing validation refuse the signature and mismatched-name wording is recorded',async()=>{
  const f=await fixture();
  try{
    const r=await f.create([1]);await f.invite();const t=f.token(0),view=await f.open(r.id,t);
    const base={printedDate:view.printedDate,consent:{version:SIGNER_CONSENT_VERSION,accepted:true as const},documentSha256:view.documentSha256} as const;
    f.blockImage(async()=>{f.advance(86400000);});
    await expect(f.service.submitSignature(r.id,t,{...base,signature:{method:'drawn',imagePng:'data:image/png;base64,AAAA'}},origin)).rejects.toMatchObject({code:'date_changed'});
    expect((await f.service.getRequest(f.caller,r.id)).status).toBe('in_progress');
    const current=await f.service.openSigning(r.id,t,origin);
    await f.service.submitSignature(r.id,t,{...base,printedDate:current.printedDate,signature:{method:'typed',typedName:'Different',nameDifferenceAccepted:true}},origin);
    expect((await f.service.listEvidence(f.caller,r.id)).find(e=>e.type==='signed')?.signature?.nameDifferenceStatement).toBe(current.nameDifferenceStatement);
  }finally{await f.db.close();}
});

it.skipIf(!databaseUrl)('changing the stored draft signer list also invalidates a placement revision',async()=>{
  const f=await fixture();
  try{
    const r=await f.create([1],false);const session=await f.service.createPlacementSession(f.caller,r.id);
    const t=new URLSearchParams(new URL(session.url).hash.slice(1)).get('t')!;
    const before=await f.service.openPlacement(r.id,t);
    await f.db.store.forAccount(f.caller.accountId,async tx=>{
      const current=(await tx.lockRequest(r.id))!;
      current.request.signers[0]!.name='Changed signer';
      await tx.updateRequest(current);
    });
    expect((await f.service.openPlacement(r.id,t)).revision).toBe(before.revision+1);
    await expect(f.service.savePlacement(r.id,t,{revision:before.revision,placement:{mode:'signature_page'}})).rejects.toMatchObject({code:'placement_changed'});
  }finally{await f.db.close();}
});
