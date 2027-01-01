import {expect,it} from 'vitest';
import {databaseUrl} from '../../store/__tests__/database.js';
import {fixture,origin} from './fixture.js';

it.skipIf(!databaseUrl)('queues one outcome per contacted signer, excluding the decliner',async()=>{
  const f=await fixture();
  try{
    const draft=await f.create([1],false);
    await f.service.voidRequest(f.caller,draft.id,'Cancelled',origin);
    const r=await f.create([1,1,2]);
    await f.invite();
    await f.service.decline(r.id,f.token(0),{},origin);
    const jobs=await f.db.store.system.claimJobs(100,60,['notify_outcome']);
    expect(jobs).toHaveLength(1);
    const j=jobs[0]!.job;
    if(j.kind!=='notify_outcome')throw new Error('Wrong job');
    expect(j.signerId).toBe(r.signers.find(s=>s.email!==f.messages[0]?.to.email&&s.order===1)?.id);
    await f.service.runNotifyOutcome(j);
    expect(f.messages.at(-1)?.text).toContain('A decline was recorded');
    expect(f.messages.at(-1)?.to.email).not.toBe(f.messages[0]?.to.email);
  }finally{await f.db.close();}
});

it.skipIf(!databaseUrl)('completion gives signers hashes and a files link',async()=>{
  const f=await fixture();
  try{
    const r=await f.create([1]);
    await f.invite();
    await f.sign(r.id,f.token(0));
    await f.finalise(r.id);
    const jobs=await f.db.store.system.claimJobs(100,60,['notify_outcome']);
    expect(jobs).toHaveLength(1);
    const j=jobs[0]!.job;
    if(j.kind!=='notify_outcome')throw new Error('Wrong job');
    await f.service.runNotifyOutcome(j);
    expect(f.messages.at(-1)?.text).toContain('Sealed PDF SHA-256:');
    expect(f.messages.at(-1)?.text).toContain('The service has recorded all required signatures');
    expect(f.messages.at(-1)?.text).not.toContain('Everyone has signed');
  }finally{await f.db.close();}
});

it.skipIf(!databaseUrl)('retries an individual outcome independently with a stable message ID',async()=>{
  const f=await fixture();
  try{
    const r=await f.create([1,1]);
    await f.invite();
    await f.service.voidRequest(f.caller,r.id,'Cancelled',origin);
    const jobs=await f.db.store.system.claimJobs(100,60,['notify_outcome']);
    expect(jobs).toHaveLength(2);
    const [first,second]=jobs.map(j=>j.job);
    if(first?.kind!=='notify_outcome'||second?.kind!=='notify_outcome')throw new Error('Wrong job');
    await f.service.runNotifyOutcome(first);
    f.failMail();
    await expect(f.service.runNotifyOutcome(second)).rejects.toThrow();
    await f.service.runNotifyOutcome(second);
    expect(f.messages[3]?.messageId).toBe(f.messages[4]?.messageId);
    expect(f.messages[2]?.messageId).not.toBe(f.messages[3]?.messageId);
    expect(f.messages[2]?.text).toContain('cancelled');
  }finally{await f.db.close();}
});
