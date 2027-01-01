import {expect,it} from 'vitest';
import {databaseUrl} from '../../store/__tests__/database.js';
import {SIGNER_CONSENT_VERSION,type SubmitSignatureInput} from '../../contract/index.js';
import {fixture,origin} from './fixture.js';

it.skipIf(!databaseUrl)('refuses missing, refused or obsolete consent at the signing service itself',async()=>{
  const f=await fixture();
  try{
    const r=await f.create([1]);await f.invite();
    const token=f.token(0),view=await f.open(r.id,token);
    const base={signature:{method:'typed',typedName:view.signerName},documentSha256:view.documentSha256,printedDate:view.printedDate} as const;
    for(const consent of [undefined,{version:SIGNER_CONSENT_VERSION,accepted:false},{version:'obsolete',accepted:true}]){
      await expect(f.service.submitSignature(r.id,token,{...base,consent} as SubmitSignatureInput,origin)).rejects.toMatchObject({code:'invalid_request'});
    }
    expect((await f.service.listEvidence(f.caller,r.id)).some(e=>e.type==='signed')).toBe(false);
    await f.service.submitSignature(r.id,token,{...base,consent:{version:SIGNER_CONSENT_VERSION,accepted:true}},origin);
  }finally{await f.db.close();}
});
