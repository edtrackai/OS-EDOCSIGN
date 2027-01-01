import {expect,it} from 'vitest';
import {databaseUrl} from '../../store/__tests__/database.js';
import {fixture,origin} from './fixture.js';

it.skipIf(!databaseUrl)('seed 12505: cancellation notifies a signer whose replaced invitation is still being sent',async()=>{
  const f=await fixture();
  try{
    const r=await f.create([1]);
    const [job]=await f.claim();
    let entered!:()=>void,release!:()=>void;
    const started=new Promise<void>(resolve=>{entered=resolve;});
    const hold=new Promise<void>(resolve=>{release=resolve;});
    f.blockMail(async()=>{entered();await hold;});
    const mailing=f.service.runInviteSigner(job!);
    await started;
    try{
      f.advance(60000);
      await f.service.resendRequest(f.caller,r.id,origin);
      await f.service.voidRequest(f.caller,r.id,'Cancelled',origin);
      const outcomes=await f.db.store.system.claimJobs(10,60,['notify_outcome']);
      expect(outcomes).toHaveLength(1);
      f.blockMail();
      if(outcomes[0]?.job.kind==='notify_outcome')await f.service.runNotifyOutcome(outcomes[0].job);
      expect(f.messages.at(-1)?.text).toContain('cancelled');
    }finally{release();await mailing;}
    expect((await f.db.store.forAccount(f.caller.accountId,tx=>tx.getRequest(r.id)))?.signerSecrets[0]?.sentGeneration).toBe(1);
  }finally{await f.db.close();}
});

it.skipIf(!databaseUrl)('seed 12505: an SMTP failure after handover still requires an outcome email',async()=>{
  const f=await fixture();
  try{
    const r=await f.create([1]);
    const [job]=await f.claim();
    f.failMail();
    await expect(f.service.runInviteSigner(job!)).rejects.toMatchObject({code:'unavailable'});
    const before=(await f.db.store.forAccount(f.caller.accountId,tx=>tx.getRequest(r.id)))!;
    expect(before.signerSecrets[0]?.sentGeneration).toBe(0);
    await f.service.voidRequest(f.caller,r.id,'Cancelled',origin);
    const outcomes=await f.db.store.system.claimJobs(10,60,['notify_outcome']);
    expect(outcomes).toHaveLength(1);
    if(outcomes[0]?.job.kind!=='notify_outcome')throw new Error('Wrong job');
    await f.service.runNotifyOutcome(outcomes[0].job);
    expect(f.messages.at(-1)?.text).toContain('cancelled');
  }finally{await f.db.close();}
});
