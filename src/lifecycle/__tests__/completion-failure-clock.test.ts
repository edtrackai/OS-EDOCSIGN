import {expect,it} from 'vitest';
import {JOB_ATTEMPT_LIMITS} from '../../contract/index.js';
import {databaseUrl} from '../../store/__tests__/database.js';
import {fixture} from './fixture.js';

it.skipIf(!databaseUrl).each([0,300_000])('exhausted finalisation and retry preserve evidence order with a %i ms clock adjustment',async skew=>{
  const f=await fixture();
  try{
    const databaseNow=async()=>((await f.db.sql.query('SELECT clock_timestamp() AS now')).rows[0].now as Date).getTime();
    const anchor=await databaseNow();
    f.advance(anchor-Date.parse('2026-01-01T00:00:00Z'));
    const r=await f.create([1]);await f.invite();
    f.advance(skew);await f.sign(r.id,f.token(0));
    const signed=(await f.service.getRequest(f.caller,r.id)).signers[0]!.signedAt!;
    expect((await f.service.listEvidence(f.caller,r.id)).at(-1)?.occurredAt).toBe(signed);
    f.advance(-skew);
    let beforeFailure=0;
    for(let attempt=1;attempt<=JOB_ATTEMPT_LIMITS.ordinary;attempt++){
      const [claimed]=await f.db.store.system.claimJobs(1,60,['finalise_request']);
      expect(claimed?.attempt).toBe(attempt);
      f.failSeal();
      await expect(f.finalise(r.id)).rejects.toThrow('Sealing failure');
      if(attempt===JOB_ATTEMPT_LIMITS.ordinary)beforeFailure=await databaseNow();
      expect(await f.db.store.system.failClaim(claimed!.id,claimed!.attempt,'failure',attempt===JOB_ATTEMPT_LIMITS.ordinary?null:0)).toBe(true);
    }
    const afterFailure=await databaseNow();
    expect((await f.service.getRequest(f.caller,r.id)).problem).toBe('completion_failed');
    const failed=(await f.service.listEvidence(f.caller,r.id)).at(-1)!;
    expect(failed.type).toBe('completion_failed');
    const jobEvents=await f.db.store.system.claimJobs(100,60,['fan_out_event']);
    const failures=jobEvents.flatMap(j=>j.job.kind==='fan_out_event'&&j.job.event.type==='request.completion_failed'?[j.job.event]:[]);
    expect(failures).toHaveLength(1);
    expect(await f.db.store.system.retryFailedJobs()).toBe(1);
    const [retry]=await f.db.store.system.claimJobs(1,60,['finalise_request']);
    f.advance(await databaseNow()-anchor);
    await f.finalise(r.id);
    expect(await f.db.store.system.completeClaim(retry!.id,retry!.attempt)).toBe(true);
    const result=await f.service.getRequest(f.caller,r.id);
    const times=(await f.service.listEvidence(f.caller,r.id)).map(e=>e.occurredAt);
    expect(times).toEqual([...times].sort());
    expect(result.completedAt!>=signed).toBe(true);
    expect(result.status).toBe('completed');
    expect(result.problem).toBeNull();
    expect(failures[0]!.occurredAt).toBe(failed.occurredAt);
    if(skew)expect(failed.occurredAt).toBe(signed);
    else{
      expect(Date.parse(failed.occurredAt)).toBeGreaterThanOrEqual(beforeFailure);
      expect(Date.parse(failed.occurredAt)).toBeLessThanOrEqual(afterFailure);
    }
  }finally{await f.db.close();}
});
