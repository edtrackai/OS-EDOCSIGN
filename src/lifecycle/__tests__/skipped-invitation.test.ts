import type {ContactRecord} from '../evidence-state.js';
import {expect,it} from 'vitest';
import pg from 'pg';
import {databaseUrl} from '../../store/__tests__/database.js';
import {deleteRecord,pendingOutcomeNotices} from '../../store/index.js';
import {fixture,origin} from './fixture.js';

it.skipIf(!databaseUrl).each([false,true])('does not mark the certainly skipped invitation (earlier uncertainty=%s)',async uncertain=>{
  const f=await fixture();const original=f.db.store.forAccount.bind(f.db.store);
  const admin=new pg.Client({connectionString:f.db.adminUrl});
  try{
    await admin.connect();const r=await f.create([1]);let [job]=await f.claim();
    if(uncertain){f.failMail();await expect(f.service.runInviteSigner(job!)).rejects.toThrow();f.advance(60000);await f.service.resendRequest(f.caller,r.id,origin);[job]=await f.claim();}
    const previous=(await original(f.caller.accountId,tx=>tx.getRequest(r.id)))!.signerSecrets[0]!;
    let interrupted=false;
    f.db.store.forAccount=async(account,work)=>{
      const result=await original(account,work);
      if(!interrupted&&result&&typeof result==='object'&&'r' in result&&'s' in result){interrupted=true;await f.service.voidRequest(f.caller,r.id,'Cancelled',origin);}
      return result;
    };
    await f.service.runInviteSigner(job!);expect(interrupted).toBe(true);
    const after=(await original(f.caller.accountId,tx=>tx.getRequest(r.id)))!.signerSecrets[0]!;
    const notices=await pendingOutcomeNotices(admin,f.caller.accountId,'request',r.id);
    const remove=()=>deleteRecord(admin,f.caller.accountId,'request',r.id,'Test',r.id,new Date().toISOString());
    if(uncertain)await expect(remove()).rejects.toMatchObject({code:'invalid_state',waiting:1,failed:0});
    for(const {job:outcome} of await f.db.store.system.claimJobs(10,60,['notify_outcome']))if(outcome.kind==='notify_outcome')await f.service.runNotifyOutcome(outcome);
    expect(after).toMatchObject({attemptedGeneration:(previous as ContactRecord).attemptedGeneration,attemptedAt:(previous as ContactRecord).attemptedAt});
    expect(notices).toEqual({waiting:uncertain?1:0,failed:0});
    expect(f.messages.filter(m=>m.text.includes('was cancelled'))).toHaveLength(uncertain?1:0);
    expect(f.messages.filter(m=>m.text.includes('/sign/'))).toHaveLength(uncertain?1:0);
    await remove();
  }finally{f.db.store.forAccount=original;await admin.end();await f.db.close();}
});

it.skipIf(!databaseUrl)('a skipped attempt preserves a newer uncertain attempt at the same time',async()=>{
  const f=await fixture();const original=f.db.store.forAccount.bind(f.db.store);
  try{
    const r=await f.create([1]);const [job]=await f.claim();
    let interrupted=false;
    f.db.store.forAccount=async(account,work)=>{
      const result=await original(account,work);
      if(!interrupted&&result&&typeof result==='object'&&'r' in result&&'s' in result){
        interrupted=true;
        f.failMail();
        await expect(f.service.runInviteSigner(job!)).rejects.toThrow();
        await f.service.voidRequest(f.caller,r.id,'Cancelled',origin);
      }
      return result;
    };
    await f.service.runInviteSigner(job!);
    expect(interrupted).toBe(true);
    const stored=(await original(f.caller.accountId,tx=>tx.getRequest(r.id)))!;
    expect(stored.signerSecrets[0]).toMatchObject({attemptedGeneration:1,attemptedAt:'2026-01-01T00:00:00.000Z'});
    expect(f.messages).toHaveLength(1);
  }finally{f.db.store.forAccount=original;await f.db.close();}
});
