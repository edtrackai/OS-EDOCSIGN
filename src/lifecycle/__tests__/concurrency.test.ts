import { createHmac } from 'node:crypto';
import { expect,it } from 'vitest';
import { databaseUrl } from '../../store/__tests__/database.js';
import { fixture,origin } from './fixture.js';

it.skipIf(!databaseUrl)('serialises simultaneous signers and duplicate submissions',async()=>{
  const f=await fixture();
  try{
    const r=await f.create([1,1,2]);
    await f.invite();
    expect(f.messages).toHaveLength(2);
    expect(r.signers[2]?.status).toBe('waiting');
    const futureToken=createHmac('sha256',f.linkKey).update(r.id+'.'+r.signers[2]!.id+'.1').digest('base64url');
    await expect(f.sign(r.id,futureToken)).rejects.toMatchObject({code:'link_invalid'});
    await Promise.all([f.sign(r.id,f.token(0)),f.sign(r.id,f.token(1))]);
    await expect(f.sign(r.id,f.token(0))).rejects.toMatchObject({code:'link_invalid'});
    await f.invite();
    expect(f.messages).toHaveLength(3);
    const results=await Promise.allSettled([f.sign(r.id,f.token(2)),f.sign(r.id,f.token(2))]);
    expect(results.filter(x=>x.status==='fulfilled')).toHaveLength(1);
    expect((await f.service.getRequest(f.caller,r.id)).status).toBe('completing');
    expect((await f.service.listEvidence(f.caller,r.id)).filter(e=>e.type==='signed')).toHaveLength(3);
  }finally{await f.db.close();}
});

it.skipIf(!databaseUrl)('serialises signing against voiding',async()=>{
  const f=await fixture();
  try{
    const r=await f.create([1]);
    await f.invite();
    const results=await Promise.allSettled([f.sign(r.id,f.token(0)),f.service.voidRequest(f.caller,r.id,'Cancelled',origin)]);
    expect(results.filter(x=>x.status==='fulfilled')).toHaveLength(1);
    expect(['completing','voided']).toContain((await f.service.getRequest(f.caller,r.id)).status);
    await expect(f.service.openSigning(r.id,f.token(0),origin)).rejects.toMatchObject({code:'link_invalid'});
  }finally{await f.db.close();}
});
