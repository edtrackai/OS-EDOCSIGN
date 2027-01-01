import {expect,it} from 'vitest';
import {databaseUrl} from '../../store/__tests__/database.js';
import {fixture,origin} from './fixture.js';
import type {ContactRecord} from '../evidence-state.js';

it.skipIf(!databaseUrl)('rechecks contact just before sending a cancellation notice',async()=>{
  const f=await fixture();const original=f.db.store.forAccount.bind(f.db.store);
  try{
    const r=await f.create([1]);
    await original(f.caller.accountId,async tx=>{const stored=(await tx.lockRequest(r.id))!;const s=stored.signerSecrets[0]! as ContactRecord;s.attemptedGeneration=1;s.attemptedAt=new Date().toISOString();await tx.updateRequest(stored);});
    await f.service.voidRequest(f.caller,r.id,'Cancelled',origin);
    const [outcome]=await f.db.store.system.claimJobs(1,60,['notify_outcome']);
    if(outcome?.job.kind!=='notify_outcome')throw new Error('Expected outcome');
    let interrupted=false;
    f.db.store.forAccount=async(account,work)=>{
      const result=await original(account,work);
      if(!interrupted&&result&&typeof result==='object'&&'messageId' in result){
        interrupted=true;
        // Simulate the contact record changing between the two notice checks.
        await original(account,async tx=>{const stored=(await tx.lockRequest(r.id))!;const s=stored.signerSecrets[0]! as ContactRecord;s.attemptedGeneration=0;s.attemptedAt=null;await tx.updateRequest(stored);});
      }
      return result;
    };
    await f.service.runNotifyOutcome(outcome.job);expect(interrupted).toBe(true);expect(f.messages).toEqual([]);
  }finally{f.db.store.forAccount=original;await f.db.close();}
});
