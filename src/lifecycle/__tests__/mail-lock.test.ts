import {expect,it} from 'vitest';
import {databaseUrl} from '../../store/__tests__/database.js';
import {fixture,origin} from './fixture.js';

it.skipIf(!databaseUrl)('resending does not wait for slow mail and stale mail records nothing',async()=>{
  const f=await fixture();
  try{
    const r=await f.create([1]);
    const [job]=await f.claim();
    let entered!:()=>void,release!:()=>void;
    const started=new Promise<void>(r=>{entered=r;});
    const hold=new Promise<void>(r=>{release=r;});
    f.blockMail(async()=>{entered();await hold;});
    const sending=f.service.runInviteSigner(job!);
    await started;
    try{
      f.advance(60000);
    await f.service.resendRequest(f.caller,r.id,origin);
    }finally{release();}
    await sending;
    expect((await f.service.listEvidence(f.caller,r.id)).filter(e=>e.type==='invited')).toEqual([]);
    f.blockMail();
    await f.invite();
    const events=(await f.service.listEvidence(f.caller,r.id)).filter(e=>e.type==='invited');
    expect(events).toHaveLength(1);
    expect(events[0]?.reason).toBeNull();
    const stored=await f.db.store.forAccount(f.caller.accountId,tx=>tx.getRequest(r.id));
    expect(stored?.signerSecrets[0]?.sentGeneration).toBe(2);
  }finally{await f.db.close();}
});
