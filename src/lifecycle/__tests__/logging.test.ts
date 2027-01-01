import {expect,it} from 'vitest';
import {databaseUrl} from '../../store/__tests__/database.js';
import {fixture} from './fixture.js';

it.skipIf(!databaseUrl)('logs fixed error codes and identifiers without invitation or recipient details',async()=>{
  const f=await fixture();
  try{
    const r=await f.create([1]);
    const [j]=await f.claim();
    f.failMail();
    await expect(f.service.runInviteSigner(j!)).rejects.toMatchObject({code:'unavailable'});
    expect(f.failures).toEqual([{requestId:r.id,kind:'invite_signer',code:'unavailable'}]);
    await f.service.runInviteSigner(j!);
    await f.sign(r.id,f.token(1));
    await f.finalise(r.id);
    const [outcome]=await f.db.store.system.claimJobs(10,60,['notify_outcome']);
    if(outcome?.job.kind!=='notify_outcome')throw new Error('Wrong job');
    f.failMail();
    await expect(f.service.runNotifyOutcome(outcome.job)).rejects.toThrow();
    expect(f.failures.at(-1)).toEqual({requestId:r.id,kind:'notify_outcome',code:'internal_error',error:expect.any(Error)});
  }finally{await f.db.close();}
});

it.skipIf(!databaseUrl)('seed 12515: SMTP authentication diagnostics reach the safe logger without SMTP text',async()=>{
  const f=await fixture();
  try{
    const r=await f.create([1]);const [job]=await f.claim();
    const cause=Object.assign(new Error('private sender@example.com password'),{code:'EAUTH',responseCode:535,response:'private recipient@example.com'});
    f.failMail(new Error('Mail failed',{cause}));
    const {describeError}=await import('../../config/logger.js');
    let caught:unknown;
    try{await f.service.runInviteSigner(job!);}catch(error){caught=error;}
    const described=describeError(caught);
    expect(described).toMatchObject({code:'EAUTH',smtpCode:535});
    expect(JSON.stringify(described)).not.toContain('private');
    expect(JSON.stringify(described)).not.toContain('@example.com');
    expect(f.failures.at(-1)).toMatchObject({requestId:r.id,kind:'invite_signer',error:expect.any(Error)});
  }finally{await f.db.close();}
});
