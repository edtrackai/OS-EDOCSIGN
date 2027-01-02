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
    expect(f.messages.at(-1)).toMatchObject({subject:'“Agreement <&>” will not be signed',text:'Sent through a signing service.\n\nHello Signer 1,\n\nSomebody declined to sign “Agreement <&>” from Sender. Nobody can sign it any more, and you do not need to do anything.'});
    expect(f.messages.at(-1)?.to.email).not.toBe(f.messages[0]?.to.email);
  }finally{await f.db.close();}
});

it.skipIf(!databaseUrl)('completion gives signers a files link, and leaves the fingerprints to the certificate and the proof',async()=>{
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
    expect(f.messages.at(-1)?.subject).toBe('Your signed copy of “Agreement <&>”');
    expect(f.messages.at(-1)?.text).toContain('is finished: all signatures are there.');
    expect(f.messages.at(-1)?.text).not.toMatch(/SHA|[0-9a-f]{64}/);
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
    expect(f.messages[2]?.subject).toBe('“Agreement <&>” was cancelled');
  }finally{await f.db.close();}
});

it.skipIf(!databaseUrl)('says that the time is over, and a long title does not fill the subject',async()=>{
  const f=await fixture();
  try{
    const title='Agreement '+'x'.repeat(180),r=await f.create([1],true,undefined,{title,expiresInDays:3});
    await f.invite();
    f.advance(4*86400000);await f.service.expireDue(100);
    const [job]=await f.db.store.system.claimJobs(100,60,['notify_outcome']);
    if(job?.job.kind!=='notify_outcome')throw new Error('Wrong job');
    await f.service.runNotifyOutcome(job.job);
    const {subject,text}=f.messages.at(-1)!;
    expect(r.status).toBe('in_progress');
    expect(subject).toBe('The time to sign “'+title.slice(0,59)+'…” is over');
    expect(text).toBe('Sent through a signing service.\n\nHello Signer 0,\n\nNot everybody signed “'+title+'” from Sender in time. Nobody can sign it any more, and you do not need to do anything.');
  }finally{await f.db.close();}
});

it.skipIf(!databaseUrl).each(['completed','declined','voided','expired'] as const)('everybody gets the email about the end once when it is %s, also after a failed try and when the job comes back',async ending=>{
  const f=await fixture();
  try{
    const r=await f.create([1,1]);await f.invite();
    if(ending==='voided')await f.service.voidRequest(f.caller,r.id,'Cancelled',origin);
    else if(ending==='declined')await f.service.decline(r.id,f.token(0),{},origin);
    else if(ending==='expired'){f.advance(91*86400000);await f.service.expireDue(100);}
    else{await f.sign(r.id,f.token(0));await f.sign(r.id,f.token(1));await f.finalise(r.id);}
    const jobs=(await f.db.store.system.claimJobs(100,60,['notify_outcome'])).map(({job})=>job);
    expect(jobs).toHaveLength(ending==='declined'?1:2);
    for(const job of jobs){
      if(job.kind!=='notify_outcome')throw new Error('Wrong job');
      const before=f.messages.length;
      f.failMail();await expect(f.service.runNotifyOutcome(job)).rejects.toThrow();
      await f.service.runNotifyOutcome(job);
      // As when a server stops after the email and before it has written down that the job is done.
      await f.service.runNotifyOutcome(job);await f.service.runNotifyOutcome(job);
      const mine=f.messages.slice(before);
      expect([mine.length,new Set(mine.map(({messageId})=>messageId)).size]).toEqual([2,1]);
      expect(mine[0]!.messageId.startsWith(r.id+'.'+job.signerId+'.'+ending)).toBe(true);
    }
  }finally{await f.db.close();}
});
