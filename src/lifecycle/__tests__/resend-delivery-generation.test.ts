import {expect,it} from 'vitest';
import {databaseUrl} from '../../store/__tests__/database.js';
import {SIGNER_CONSENT_VERSION} from '../../contract/index.js';
import {collect,fixture,origin} from './fixture.js';

it.skipIf(!databaseUrl)('a replacement link requires its own entire document release',async()=>{
  const f=await fixture();
  try{
    const r=await f.create([1]);await f.invite();
    await f.open(r.id,f.token(0));
    f.advance(60000);await f.service.resendRequest(f.caller,r.id,origin);await f.invite();
    const token=f.token(1),view=await f.service.openSigning(r.id,token,origin);
    const input={signature:{method:'typed',typedName:view.signerName},consent:{version:SIGNER_CONSENT_VERSION,accepted:true},documentSha256:view.documentSha256,printedDate:view.printedDate} as const;
    await expect(f.service.submitSignature(r.id,token,input,origin)).rejects.toMatchObject({code:'document_not_opened'});
    await collect(await f.service.readSigningDocument(r.id,token,origin));
    expect((await f.service.listEvidence(f.caller,r.id)).filter(e=>e.type==='document_delivered').map(e=>e.reason)).toEqual(['Link generation 1','Link generation 2']);
    await f.service.submitSignature(r.id,token,input,origin);
  }finally{await f.db.close();}
});
