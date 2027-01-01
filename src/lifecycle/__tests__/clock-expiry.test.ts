import {expect,it} from 'vitest';
import {databaseUrl} from '../../store/__tests__/database.js';
import {fixture,origin} from './fixture.js';

it.skipIf(!databaseUrl)('seed 12509: backward clock adjustment preserves evidence and signature order',async()=>{
  const f=await fixture();
  try{
    const r=await f.create([1,2]);await f.invite();
    f.advance(120000);await f.sign(r.id,f.token(0));await f.invite();
    f.advance(-60000);await f.sign(r.id,f.token(1));await f.finalise(r.id);
    const events=await f.service.listEvidence(f.caller,r.id);
    const times=events.map(e=>e.occurredAt);
    expect(times).toEqual([...times].sort());
    expect(f.warnings).toContain('evidence_clock_moved');
    const result=await f.service.getRequest(f.caller,r.id);
    expect(result.signers[1]!.signedAt! >= result.signers[0]!.signedAt!).toBe(true);
    expect(result.completedAt! >= result.signers[1]!.signedAt!).toBe(true);
  }finally{await f.db.close();}
});

it.skipIf(!databaseUrl)('seed 12510: cancellation after the deadline records expiry first',async()=>{
  const f=await fixture();
  try{
    const r=await f.create([1]);f.advance(15*86400000);
    const ended=await f.service.voidRequest(f.caller,r.id,'Cancelled',origin);
    expect(ended.status).toBe('expired');
    expect((await f.service.listEvidence(f.caller,r.id)).at(-1)?.type).toBe('expired');
  }finally{await f.db.close();}
});

it.skipIf(!databaseUrl)('resend after expiry commits expiry and refuses the resend',async()=>{
  const f=await fixture();
  try{
    const r=await f.create([1]);f.advance(15*86400000);
    await expect(f.service.resendRequest(f.caller,r.id,origin)).rejects.toMatchObject({code:'invalid_state'});
    expect((await f.service.getRequest(f.caller,r.id)).status).toBe('expired');
  }finally{await f.db.close();}
});

it.skipIf(!databaseUrl)('records the size of a backwards clock adjustment and keeps the printed signing date consistent with evidence',async()=>{
  const f=await fixture();
  try{
    const r=await f.create([1]);await f.invite();
    f.advance(86400000);await f.service.openSigning(r.id,f.token(0),origin);
    f.advance(-86400000);
    const view=await f.service.openSigning(r.id,f.token(0),origin);
    expect(view.printedDate).toBe('2026-01-02 UTC');
    expect(f.warningFields).toContainEqual(expect.objectContaining({requestId:r.id,durationMs:86400000}));
    const {createLogger}=await import('../../config/logger.js');
    const lines:string[]=[];
    createLogger(line=>lines.push(line)).warn('evidence_clock_moved',f.warningFields.at(-1));
    expect(JSON.parse(lines[0]!)).toMatchObject({message:'evidence_clock_moved',durationMs:86400000});
  }finally{await f.db.close();}
});

it.skipIf(!databaseUrl)('a future evidence timestamp does not extend the signing deadline after clock recovery',async()=>{
  const f=await fixture();
  try{
    const r=await f.create([1],false);
    f.advance(30*86400000);
    await f.service.replacePlacement(f.caller,r.id,{mode:'signature_page'});
    f.advance(-30*86400000);
    const sent=await f.service.sendRequest(f.caller,r.id,origin);
    expect(sent.expiresAt).toBe('2026-01-15T00:00:00.000Z');
    expect(f.warningFields).toContainEqual(expect.objectContaining({requestId:r.id,durationMs:30*86400000}));
  }finally{await f.db.close();}
});

it.skipIf(!databaseUrl)('files expiry uses the completion wall clock even if evidence is clamped',async()=>{
  const f=await fixture();
  try{
    const r=await f.create([1]);await f.invite();
    f.advance(120000);await f.sign(r.id,f.token(0));
    f.advance(-60000);await f.finalise(r.id);
    const stored=await f.db.store.forAccount(f.caller.accountId,tx=>tx.getRequest(r.id));
    expect(stored?.request.completedAt).toBe('2026-01-01T00:02:00.000Z');
    expect(stored?.signerSecrets[0]?.filesTokenExpiresAt).toBe('2026-04-01T00:01:00.000Z');
  }finally{await f.db.close();}
});

it.skipIf(!databaseUrl)('a future recorded signature time does not extend completed files links',async()=>{
  const f=await fixture();
  try{
    const r=await f.create([1]);await f.invite();
    f.advance(86400000);await f.sign(r.id,f.token(0));
    f.advance(-86400000);await f.finalise(r.id);
    const record=(await f.db.store.forAccount(f.caller.accountId,tx=>tx.getRequest(r.id)))!;
    expect(record.request.completedAt).toBe('2026-01-02T00:00:00.000Z');
    expect(record.signerSecrets[0]?.filesTokenExpiresAt).toBe('2026-04-01T00:00:00.000Z');
  }finally{await f.db.close();}
});
