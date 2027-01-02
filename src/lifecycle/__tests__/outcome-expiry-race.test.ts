import {expect,it} from 'vitest';
import {databaseUrl} from '../../store/__tests__/database.js';
import {fixture} from './fixture.js';
import {LIMITS} from '../../contract/index.js';

it.skipIf(!databaseUrl)('a file link expiring between transactions has matching text and URL',async()=>{
  const f=await fixture();const original=f.db.store.forAccount.bind(f.db.store);
  try{
    const r=await f.create([1]);await f.invite();await f.sign(r.id,f.token(0));await f.finalise(r.id);
    const [outcome]=await f.db.store.system.claimJobs(1,60,['notify_outcome']);
    if(outcome?.job.kind!=='notify_outcome')throw new Error('Expected outcome');
    f.advance(LIMITS.filesLinkDays*86400000-1);
    let interrupted=false;
    f.db.store.forAccount=async(account,work)=>{
      const result=await original(account,work);
      if(!interrupted&&result&&typeof result==='object'&&'messageId' in result){interrupted=true;f.advance(1);}
      return result;
    };
    await f.service.runNotifyOutcome(outcome.job);expect(interrupted).toBe(true);
    const mail=f.messages.at(-1)!;expect(mail.text).toContain('download link has expired');expect(mail.subject).toBe('“Agreement <&>” is finished');expect(mail.text).not.toContain('Use the link');expect(mail.text).not.toContain('/files/');expect(mail.html).not.toContain('/files/');
  }finally{f.db.store.forAccount=original;await f.db.close();}
});
