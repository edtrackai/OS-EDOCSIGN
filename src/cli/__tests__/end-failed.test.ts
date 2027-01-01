import {expect,it} from 'vitest';
import {databaseUrl} from '../../store/__tests__/database.js';
import {fixture,origin} from '../../lifecycle/__tests__/fixture.js';
import {realIds} from '../../lifecycle/index.js';
import {endFailedCommand} from '../index.js';

it.skipIf(!databaseUrl)('seed 1102: operator ends only a permanently failed sealing request and releases reserved storage',async()=>{
  const f=await fixture(2.5*1024*1024+9);
  try{
    const r=await f.create([1]);
    await f.invite();
    await f.sign(r.id,f.token(0));
    const command=()=>endFailedCommand(['end-failed',f.caller.accountId,r.id,'Cannot produce the final PDF'],f.db.store,{now:()=>new Date()},realIds,()=>{});
    await expect(command()).rejects.toMatchObject({code:'invalid_state'});
    const [job]=await f.db.store.system.claimJobs(1,60,['finalise_request']);
    await f.db.store.system.failClaim(job!.id,job!.attempt,'failure',null);
    await expect(f.create([1])).rejects.toMatchObject({code:'storage_limit'});
    await command();
    expect((await f.service.getRequest(f.caller,r.id)).status).toBe('voided');
    expect((await f.service.listEvidence(f.caller,r.id)).at(-1)).toMatchObject({type:'voided',reason:'Sealing failed: Cannot produce the final PDF'});
    const jobs=await f.db.store.system.claimJobs(100,60,['notify_outcome','fan_out_event']);
    expect(jobs.some(j=>j.job.kind==='fan_out_event'&&j.job.event.type==='request.voided')).toBe(true);
    const outcomes=jobs.filter(j=>j.job.kind==='notify_outcome');
    expect(outcomes).toHaveLength(1);
    if(outcomes[0]?.job.kind==='notify_outcome')await f.service.runNotifyOutcome(outcomes[0].job);
    expect(f.messages.at(-1)?.text).toContain('could not produce a signed PDF');
    expect((await f.create([1])).status).toBe('in_progress');
    await expect(command()).rejects.toMatchObject({code:'invalid_state'});
  }finally{await f.db.close();}
});
