import {expect,it} from 'vitest';
import {JOB_ATTEMPT_LIMITS,type EvidenceType,type RequestEventType} from '../../contract/index.js';
import {databaseUrl} from '../../store/__tests__/database.js';
import {fixture,origin} from './fixture.js';

type Fixture=Awaited<ReturnType<typeof fixture>>;
const evidenceTypes:Record<RequestEventType,EvidenceType>={
  'request.sent':'sent','request.viewed':'document_delivered','request.signer_signed':'signed',
  'request.completion_failed':'completion_failed','request.completed':'completed',
  'request.voided':'voided','request.declined':'declined','request.expired':'expired',
};

function tickingClock(f:Fixture){
  const original=f.db.store.forAccount.bind(f.db.store);
  f.db.store.forAccount=(account,work)=>original(account,tx=>work({...tx,async appendEvidence(id,event){
    await tx.appendEvidence(id,event);
    f.advance(29);
  }}));
}

async function invite(f:Fixture){
  for(const claimed of await f.db.store.system.claimJobs(100,60,['invite_signer'])){
    if(claimed.job.kind==='invite_signer')await f.service.runInviteSigner(claimed.job);
    await f.db.store.system.completeClaim(claimed.id,claimed.attempt);
  }
}

async function events(f:Fixture){
  const jobs=await f.db.store.system.claimJobs(100,60,['fan_out_event']);
  return jobs.flatMap(j=>j.job.kind==='fan_out_event'&&j.job.event.type!=='batch.finished'?[j.job.event]:[]);
}

async function matchingEvidence(f:Fixture,recorded:Awaited<ReturnType<typeof events>>){
  expect(recorded.map(e=>e.occurredAt)).toEqual(recorded.map(e=>e.occurredAt).sort());
  for(const event of recorded){
    const evidence=(await f.service.listEvidence(f.caller,event.data.requestId)).filter(e=>e.type===evidenceTypes[event.type]&&e.signerId===event.data.signerId);
    expect(evidence).toHaveLength(1);
    expect(event.occurredAt).toBe(evidence[0]!.occurredAt);
  }
}

it.skipIf(!databaseUrl)('webhook events preserve evidence time through backwards clock movement, exhaustion and retry',async()=>{
  const f=await fixture();
  try{
    const wall=(await f.db.sql.query('SELECT clock_timestamp() AS now')).rows[0].now as Date;
    f.advance(wall.getTime()-Date.parse('2026-01-01T00:00:00Z'));
    tickingClock(f);
    const r=await f.create([1]);await invite(f);
    f.advance(300_000);await f.sign(r.id,f.token(0));f.advance(-300_000);
    for(let attempt=1;attempt<=JOB_ATTEMPT_LIMITS.ordinary;attempt++){
      const [job]=await f.db.store.system.claimJobs(1,60,['finalise_request']);
      expect(job?.attempt).toBe(attempt);
      f.failSeal();await expect(f.finalise(r.id)).rejects.toThrow('Sealing failure');
      expect(await f.db.store.system.failClaim(job!.id,job!.attempt,'failure',attempt===JOB_ATTEMPT_LIMITS.ordinary?null:0)).toBe(true);
    }
    expect(await f.db.store.system.retryFailedJobs()).toBe(1);
    const [retry]=await f.db.store.system.claimJobs(1,60,['finalise_request']);
    await f.finalise(r.id);
    expect(await f.db.store.system.completeClaim(retry!.id,retry!.attempt)).toBe(true);
    const recorded=await events(f);
    expect(recorded.map(e=>e.type)).toEqual(['request.sent','request.viewed','request.signer_signed','request.completion_failed','request.completed']);
    await matchingEvidence(f,recorded);
  }finally{await f.db.close();}
});

it.skipIf(!databaseUrl)('ordinary lifecycle webhook events use the associated evidence timestamp',async()=>{
  const f=await fixture();
  try{
    tickingClock(f);
    const decline=await f.create([1],false);
    expect(await events(f)).toEqual([]);
    await f.service.sendRequest(f.caller,decline.id,origin);await invite(f);
    await f.open(decline.id,f.token(0));await f.service.decline(decline.id,f.token(0),{},origin);
    const cancelled=await f.create([1],false);
    await f.service.voidRequest(f.caller,cancelled.id,'Cancelled',origin);
    const failed=await f.create([1]);await invite(f);
    await f.sign(failed.id,f.token(1));
    await f.service.recordCompletionFailed({kind:'finalise_request',accountId:f.caller.accountId,requestId:failed.id});
    await f.finalise(failed.id);
    const expiring=await f.create([1]);f.advance(15*86400000);
    expect(await f.service.expireDue(100)).toBe(1);
    const recorded=await events(f);
    expect(recorded.map(e=>e.type)).toEqual([
      'request.sent','request.viewed','request.declined','request.voided',
      'request.sent','request.viewed','request.signer_signed','request.completion_failed','request.completed',
      'request.sent','request.expired',
    ]);
    expect(recorded.at(-1)?.data.requestId).toBe(expiring.id);
    await matchingEvidence(f,recorded);
  }finally{await f.db.close();}
});
