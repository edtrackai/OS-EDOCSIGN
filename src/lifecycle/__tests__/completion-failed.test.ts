import {expect,it} from 'vitest';
import {databaseUrl} from '../../store/__tests__/database.js';
import {fixture} from './fixture.js';

it.skipIf(!databaseUrl)('permanent finishing failure records one problem and one event; success clears it',async()=>{
  const f=await fixture();
  try{
    const r=await f.create([1]);await f.invite();await f.sign(r.id,f.token(0));
    const [job]=await f.db.store.system.claimJobs(1,60,['finalise_request']);
    await f.db.store.system.failClaim(job!.id,job!.attempt,'failure',null);
    expect((await f.service.getRequest(f.caller,r.id)).problem).toBe('completion_failed');
    await f.db.store.system.failClaim(job!.id,job!.attempt,'failure',null);
    expect((await f.service.listEvidence(f.caller,r.id)).filter(e=>e.type==='completion_failed')).toHaveLength(1);
    const events=await f.db.store.system.claimJobs(100,60,['fan_out_event']);
    expect(events.filter(j=>j.job.kind==='fan_out_event'&&j.job.event.type==='request.completion_failed')).toHaveLength(1);
    await f.db.store.system.retryFailedJobs();
    await f.finalise(r.id);
    expect((await f.service.getRequest(f.caller,r.id)).problem).toBeNull();
  }finally{await f.db.close();}
});

it.skipIf(!databaseUrl)('one follow-up handles exhausted crashed or ordinary finishing attempts idempotently',async()=>{
  const f=await fixture();
  try{
    const r=await f.create([1]);await f.invite();await f.sign(r.id,f.token(0));
    const j={kind:'finalise_request' as const,accountId:f.caller.accountId,requestId:r.id};
    await Promise.all([f.service.recordCompletionFailed(j),f.service.recordCompletionFailed(j)]);
    expect((await f.service.getRequest(f.caller,r.id)).problem).toBe('completion_failed');
    expect((await f.service.listEvidence(f.caller,r.id)).filter(e=>e.type==='completion_failed')).toHaveLength(1);
    const jobs=await f.db.store.system.claimJobs(100,60,['fan_out_event']);
    expect(jobs.filter(x=>x.job.kind==='fan_out_event'&&x.job.event.type==='request.completion_failed')).toHaveLength(1);
    await f.finalise(r.id);
    expect((await f.service.getRequest(f.caller,r.id)).problem).toBeNull();
    await f.service.recordCompletionFailed(j);
    expect((await f.service.getRequest(f.caller,r.id)).status).toBe('completed');
  }finally{await f.db.close();}
});
