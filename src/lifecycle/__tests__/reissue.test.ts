import {expect,it} from 'vitest';
import {randomBytes} from 'node:crypto';
import {databaseUrl} from '../../store/__tests__/database.js';
import {fixture,origin} from './fixture.js';
import {realIds} from '../index.js';

it.skipIf(!databaseUrl)('a queued invitation rebuilt with a changed key gets a fresh live generation',async()=>{
  const f=await fixture();
  try{
    const r=await f.create([1]);
    randomBytes(32).copy(f.linkKey);
    await f.invite();
    expect(f.messages).toHaveLength(0);
    await f.invite();
    expect(f.messages).toHaveLength(1);
    expect((await f.service.openSigning(r.id,f.token(0),origin)).signerName).toBe('Signer 0');
    expect((await f.service.listEvidence(f.caller,r.id)).some(e=>e.type==='resent'&&e.reason==='Link key changed')).toBe(true);
  }finally{await f.db.close();}
});
it.skipIf(!databaseUrl)('operator reissue revokes live signing and placement links after key rotation',async()=>{
  const f=await fixture();
  try{
    const r=await f.create([1]);await f.invite();
    const old=f.token(0);
    const draft=await f.create([1],false);
    const session=await f.service.createPlacementSession(f.caller,draft.id);
    const placement=new URLSearchParams(new URL(session.url).hash.slice(1)).get('t')!;
    randomBytes(32).copy(f.linkKey);
    expect(await f.db.store.reissueLinks(f.linkKey,'2026-01-01T00:00:00Z',realIds)).toBe(2);
    await expect(f.service.openSigning(r.id,old,origin)).rejects.toMatchObject({code:'link_invalid'});
    await expect(f.service.openPlacement(draft.id,placement)).rejects.toMatchObject({code:'link_invalid'});
    await f.invite();
    expect((await f.service.openSigning(r.id,f.token(1),origin)).signerName).toBe('Signer 0');
  }finally{await f.db.close();}
});

it.skipIf(!databaseUrl)('operator rotation replaces completed file links without extending the deadline',async()=>{
  const f=await fixture();
  try{
    const r=await f.create([1]);await f.invite();await f.sign(r.id,f.token(0));await f.finalise(r.id);
    const send=async()=>{
      for(const j of await f.db.store.system.claimJobs(10,60,['notify_outcome'])){
        if(j.job.kind==='notify_outcome')await f.service.runNotifyOutcome(j.job);
        await f.db.store.system.completeClaim(j.id,j.attempt);
      }
      const message=f.messages.at(-1)!;
      return {message,token:new URLSearchParams(new URL(message.text.split('\n').at(-1)!).hash.slice(1)).get('t')!};
    };
    const old=await send();
    const deadline=(await f.service.openFiles(r.id,old.token)).expiresAt;
    randomBytes(32).copy(f.linkKey);
    expect(await f.db.store.reissueLinks(f.linkKey,'2026-01-01T00:00:00Z',realIds)).toBe(2);
    await expect(f.service.openFiles(r.id,old.token)).rejects.toMatchObject({code:'link_invalid'});
    const replacement=await send();
    expect(replacement.message.messageId).not.toBe(old.message.messageId);
    expect((await f.service.openFiles(r.id,replacement.token)).expiresAt).toBe(deadline);
  }finally{await f.db.close();}
});

it.skipIf(!databaseUrl)('reissuing leaked links revokes outcome-only access for a used signing link',async()=>{
  const f=await fixture();
  try{
    const r=await f.create([1,2]);await f.invite();const used=f.token(0);
    await f.sign(r.id,used);
    expect((await f.service.signingOutcome(r.id,used)).signerStatus).toBe('signed');
    randomBytes(32).copy(f.linkKey);
    await f.db.store.reissueLinks(f.linkKey,'2026-01-01T00:00:00Z',realIds);
    await expect(f.service.signingOutcome(r.id,used)).rejects.toMatchObject({code:'link_invalid'});
  }finally{await f.db.close();}
});
