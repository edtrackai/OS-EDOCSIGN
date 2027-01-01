import {expect,it} from 'vitest';
import {databaseUrl} from '../../store/__tests__/database.js';
import {fixture,origin} from './fixture.js';

function gate(){
  let release!:()=>void;
  const ready=new Promise<void>(resolve=>{release=resolve;});
  return {ready,release};
}

it.skipIf(!databaseUrl)('cancellation notices cannot run ahead of an invitation that has not started',async()=>{
  const f=await fixture();const original=f.db.store.forAccount.bind(f.db.store);
  try{
    const r=await f.create([1]);const [job]=await f.claim();
    let interrupted=false;
    f.db.store.forAccount=async(account,work)=>{
      const result=await original(account,work);
      if(!interrupted&&result&&typeof result==='object'&&'r' in result&&'s' in result){
        interrupted=true;
        await f.service.voidRequest(f.caller,r.id,'Cancelled',origin);
        for(const {job:outcome} of await f.db.store.system.claimJobs(10,60,['notify_outcome'])){
          if(outcome.kind==='notify_outcome')await f.service.runNotifyOutcome(outcome);
        }
      }
      return result;
    };
    await f.service.runInviteSigner(job!);
    expect(interrupted).toBe(true);
    expect(f.messages).toEqual([]);
  }finally{f.db.store.forAccount=original;await f.db.close();}
});

it.skipIf(!databaseUrl)('two skipped overlapping attempts leave no contact mark or notice',async()=>{
  const f=await fixture();const original=f.db.store.forAccount.bind(f.db.store);
  const prepared=[gate(),gate()],resume=[gate(),gate()];
  let count=0;
  try{
    const r=await f.create([1]);const [job]=await f.claim();
    f.db.store.forAccount=async(account,work)=>{
      const result=await original(account,work);
      if(count<2&&result&&typeof result==='object'&&'r' in result&&'s' in result){
        const index=count++;
        prepared[index]!.release();
        await resume[index]!.ready;
      }
      return result;
    };
    const first=f.service.runInviteSigner(job!);
    await prepared[0]!.ready;
    const second=f.service.runInviteSigner(job!);
    await prepared[1]!.ready;
    await f.service.voidRequest(f.caller,r.id,'Cancelled',origin);
    resume[0]!.release();await first;
    resume[1]!.release();await second;
    const stored=(await original(f.caller.accountId,tx=>tx.getRequest(r.id)))!;
    for(const {job:outcome} of await f.db.store.system.claimJobs(10,60,['notify_outcome'])){
      if(outcome.kind==='notify_outcome')await f.service.runNotifyOutcome(outcome);
    }
    expect(count).toBe(2);
    expect(f.messages).toEqual([]);
    expect(stored.signerSecrets[0]).toMatchObject({attemptedGeneration:0,attemptedAt:null});
  }finally{for(const g of resume)g.release();f.db.store.forAccount=original;await f.db.close();}
});

it.skipIf(!databaseUrl).each(['cancel','abort','crash'])('a cancellation after the committed mark counts as contact (%s)',async action=>{
  const f=await fixture();const original=f.db.store.forAccount.bind(f.db.store);
  try{
    const r=await f.create([1]);const [job]=await f.claim();
    const controller=new AbortController();
    let commits=0;
    f.db.store.forAccount=async(account,work)=>{
      const result=await original(account,work);
      if(result&&typeof result==='object'&&'r' in result&&'s' in result&&++commits===2){
        await f.service.voidRequest(f.caller,r.id,'Cancelled',origin);
        if(action==='crash')throw new Error('Process lost after the mark');
        if(action==='abort')controller.abort();
      }
      return result;
    };
    const send=f.service.runInviteSigner(job!,controller.signal);
    if(action==='crash')await expect(send).rejects.toThrow('Process lost after the mark');
    else if(action==='abort')await expect(send).rejects.toThrow();
    else await send;
    const stored=(await original(f.caller.accountId,tx=>tx.getRequest(r.id)))!;
    expect(stored.signerSecrets[0]).toMatchObject({attemptedGeneration:1,attemptedAt:'2026-01-01T00:00:00.000Z'});
    expect(f.messages).toHaveLength(action==='cancel'?1:0);
    for(const {job:outcome} of await f.db.store.system.claimJobs(10,60,['notify_outcome'])){
      if(outcome.kind==='notify_outcome')await f.service.runNotifyOutcome(outcome);
    }
    expect(f.messages.filter(message=>message.text.includes('was cancelled'))).toHaveLength(1);
  }finally{f.db.store.forAccount=original;await f.db.close();}
});
