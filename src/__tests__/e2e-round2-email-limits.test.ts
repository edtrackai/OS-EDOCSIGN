import { expect,it,vi } from 'vitest';
import { LIMITS } from '../contract/index.js';
import { databaseUrl } from '../store/__tests__/database.js';
import { integration } from './integration-fixture.js';
import { advanceMinutes,create,signer } from './round-two-fixture.js';

it.skipIf(!databaseUrl)('enforces recipient and account email allowances and resend spacing across restart',async()=>{
  // A small configured account allowance makes the account boundary observable without hundreds of emails.
  const accountLimit=LIMITS.emailsPerRecipientPerDay+2;
  const f=await integration({ACCOUNT_EMAILS_PER_DAY:String(accountLimit)});
  vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(new Date('2027-01-01T12:00:00Z'));
  try{
    let service=await f.start(false);const {client}=await f.account(service);
    const doc=await client.uploadPdf(f.bytes,'agreement.pdf');
    const send=(email:string)=>create(client,doc.id,[signer(email)]);
    const first=await send('one@example.com');
    await expect(client.resendRequest(first.id)).rejects.toMatchObject({status:429});
    advanceMinutes(LIMITS.resendWaitSeconds/60);
    await client.resendRequest(first.id);
    for(let i=2;i<LIMITS.emailsPerRecipientPerDay;i++)await send('one@example.com');
    await f.stop(service);service=await f.start(false);
    await expect(send('one@example.com')).rejects.toMatchObject({status:429,code:'email_limit'});
    await send('two@example.com');await send('three@example.com');
    await expect(send('four@example.com')).rejects.toMatchObject({status:429,code:'email_limit'});
    const another=await f.account(service);
    const otherDoc=await another.client.uploadPdf(f.bytes,'agreement.pdf');
    await expect(create(another.client,otherDoc.id,[signer('one@example.com')])).resolves.toMatchObject({status:'in_progress'});
    advanceMinutes(24*60);
    await expect(send('one@example.com')).resolves.toMatchObject({status:'in_progress'});
  }finally{vi.useRealTimers();await f.close();}
},45_000);
