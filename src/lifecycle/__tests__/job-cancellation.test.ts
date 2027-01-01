import {expect,it} from 'vitest';
import {databaseUrl} from '../../store/__tests__/database.js';
import {fixture} from './fixture.js';

it.skipIf(!databaseUrl)('cancelled jobs start no invitation or finalisation',async()=>{
  const f=await fixture();
  try{
    const r=await f.create([1]);const [job]=await f.claim();
    const signal=AbortSignal.abort();
    await f.service.runInviteSigner(job!,signal).catch(()=>{});
    expect(f.messages).toHaveLength(0);
    await f.service.runInviteSigner(job!);await f.sign(r.id,f.token(0));
    let sealed=false;f.blockSeal(async()=>{sealed=true;});
    await f.service.runFinalise({kind:'finalise_request',accountId:f.caller.accountId,requestId:r.id},signal).catch(()=>{});
    expect(sealed).toBe(false);
    expect((await f.service.getRequest(f.caller,r.id)).status).toBe('completing');
  }finally{await f.db.close();}
});

it.skipIf(!databaseUrl)('cancellation during sealing prevents completion',async()=>{
  const f=await fixture();
  try{
    const r=await f.create([1]);await f.invite();await f.sign(r.id,f.token(0));
    const controller=new AbortController();
    f.blockSeal(async()=>{controller.abort();});
    await f.service.runFinalise({kind:'finalise_request',accountId:f.caller.accountId,requestId:r.id},controller.signal).catch(()=>{});
    expect((await f.service.getRequest(f.caller,r.id)).status).toBe('completing');
  }finally{await f.db.close();}
});

it.skipIf(!databaseUrl)('accepted invitation records acceptance after cancellation; accepted outcome is not repeated',async()=>{
  const f=await fixture();
  try{
    const r=await f.create([1]);const [job]=await f.claim();
    const controller=new AbortController();
    f.blockMail(async()=>{controller.abort();});
    await f.service.runInviteSigner(job!,controller.signal).catch(()=>{});
    expect((await f.db.store.forAccount(f.caller.accountId,tx=>tx.getRequest(r.id)))?.signerSecrets[0]?.sentGeneration).toBe(1);
    f.blockMail();await f.sign(r.id,f.token(0));await f.finalise(r.id);
    const [outcome]=await f.db.store.system.claimJobs(1,60,['notify_outcome']);
    if(outcome?.job.kind!=='notify_outcome')throw new Error('Missing outcome');
    await f.service.runNotifyOutcome(outcome.job,AbortSignal.abort()).catch(()=>{});
    expect(f.messages).toHaveLength(1);
    const outcomeController=new AbortController();
    f.blockMail(async()=>{outcomeController.abort();});
    await f.service.runNotifyOutcome(outcome.job,outcomeController.signal);
    f.blockMail();await f.service.runNotifyOutcome(outcome.job);
    expect(f.messages).toHaveLength(2);
  }finally{await f.db.close();}
});

it.skipIf(!databaseUrl)('late seal returns quietly before touching any finished file',async()=>{
  const f=await fixture();
  try{
    const r=await f.create([1]);await f.invite();await f.sign(r.id,f.token(0));
    let entered!:()=>void,release!:()=>void;
    const started=new Promise<void>(resolve=>{entered=resolve;});
    const hold=new Promise<void>(resolve=>{release=resolve;});
    f.blockSeal(async()=>{entered();await hold;});
    const late=f.finalise(r.id);await started;
    f.blockSeal();await f.finalise(r.id);
    f.failBlob('.sealed');
    release();await late;
    expect((await f.service.listEvidence(f.caller,r.id)).filter(e=>e.type==='completed')).toHaveLength(1);
  }finally{await f.db.close();}
});
