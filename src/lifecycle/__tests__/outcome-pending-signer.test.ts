import {expect,it} from 'vitest';
import {databaseUrl} from '../../store/__tests__/database.js';
import {fixture,origin} from './fixture.js';

it.skipIf(!databaseUrl)('a used signing link can report the outcome but cannot read the document while another signer is pending',async()=>{
  const f=await fixture();
  try{
    const r=await f.create([1,2]);await f.invite();
    const token=f.token(0);await f.sign(r.id,token);
    expect(await f.service.signingOutcome(r.id,token)).toMatchObject({signerStatus:'signed',requestStatus:'in_progress'});
    await expect(f.service.readSigningDocument(r.id,token,origin)).rejects.toMatchObject({code:'link_invalid'});
    expect((await f.service.getRequest(f.caller,r.id)).status).toBe('in_progress');
  }finally{await f.db.close();}
});
