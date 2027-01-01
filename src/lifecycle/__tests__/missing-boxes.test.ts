import {expect,it} from 'vitest';
import {databaseUrl} from '../../store/__tests__/database.js';
import {fixture,origin} from './fixture.js';
import {SIGNER_CONSENT_VERSION} from '../../contract/index.js';


it.skipIf(!databaseUrl)('names every signer missing a signature field when sending a draft',async()=>{
  const f=await fixture();
  try{
    const r=await f.create([1,2],false);
    await f.service.replacePlacement(f.caller,r.id,{mode:'fields',fields:[]});
    await expect(f.service.sendRequest(f.caller,r.id,origin)).rejects.toMatchObject({code:'invalid_request',issues:[
      {path:'signers.0',message:'Each signer needs at least one signature field before sending: Signer 0'},
      {path:'signers.1',message:'Each signer needs at least one signature field before sending: Signer 1'},
    ]});
  }finally{await f.db.close();}
});
