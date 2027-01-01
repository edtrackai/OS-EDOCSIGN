import {expect,it} from 'vitest';
import {databaseUrl} from '../../store/__tests__/database.js';
import {fixture,origin} from './fixture.js';
import {SIGNER_CONSENT_VERSION} from '../../contract/index.js';

it.skipIf(!databaseUrl)('seed 12516: missing signature fields and mismatched hashes identify the corrective action',async()=>{
  const f=await fixture();
  try{
    const draft=await f.create([1],false);
    await f.service.replacePlacement(f.caller,draft.id,{mode:'fields',fields:[]});
    await expect(f.service.sendRequest(f.caller,draft.id,origin)).rejects.toMatchObject({code:'invalid_request',issues:[{path:'signers.0',message:expect.any(String)}]});
    const r=await f.create([1]);await f.invite();const t=f.token(0);await f.open(r.id,t);
    await expect(f.service.submitSignature(r.id,t,{signature:{method:'typed',typedName:'Signer 0'},consent:{version:SIGNER_CONSENT_VERSION,accepted:true},documentSha256:'0'.repeat(64),printedDate:'2026-01-01 UTC'},origin)).rejects.toMatchObject({code:'invalid_request',issues:[{path:'documentSha256',message:expect.stringContaining('Reload')}]});
  }finally{await f.db.close();}
});
