import { expect,it } from 'vitest';
import { databaseUrl } from '../../store/__tests__/database.js';
import { fixture, collect } from './fixture.js';

it.skipIf(!databaseUrl)('retries sealing and both blob writes after failure',async()=>{
  const f=await fixture();
  try{
    const r=await f.create([1]);
    await f.invite();
    await f.sign(r.id,f.token(0));
    f.failSeal();
    await expect(f.finalise(r.id)).rejects.toThrow();
    f.failBlob('.sealed');
    await expect(f.finalise(r.id)).rejects.toThrow();
    f.failBlob('.certificate');
    await expect(f.finalise(r.id)).rejects.toThrow();
    f.failAfterBlob('.certificate');
    await expect(f.finalise(r.id)).rejects.toThrow();
    await f.db.sql.query("SELECT set_config('esign.account_id',$1,false)",[f.caller.accountId]);
    const stored=(await f.db.sql.query("SELECT bytes FROM esign.blobs WHERE id LIKE $1",[r.id+'.%.sealed'])).rows[0]?.bytes;
    expect(stored).toBeUndefined();
    await f.finalise(r.id);
    await f.finalise(r.id);
    const bytes=await collect(await f.service.readFile(f.caller,r.id,'sealed'));
    expect(bytes.length).toBeGreaterThan(0);
    expect((await f.service.getRequest(f.caller,r.id)).status).toBe('completed');
    const evidence=await f.service.listEvidence(f.caller,r.id);
    expect(evidence.filter(e=>e.type==='completed')).toHaveLength(1);
    expect(evidence.find(e=>e.type==='created')?.statement?.agreedBy).toBe('Sender');
    expect(evidence.find(e=>e.type==='signed')?.statement?.text).toContain('legal signature');
  }finally{await f.db.close();}
});
