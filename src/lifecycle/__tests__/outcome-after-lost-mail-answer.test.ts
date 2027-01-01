import { expect, it } from 'vitest';
import { databaseUrl } from '../../store/__tests__/database.js';
import { fixture, origin } from './fixture.js';

it.skipIf(!databaseUrl)('notifies a signer whose invitation was accepted before the SMTP connection was lost', async () => {
  const f = await fixture();
  try {
    const request = await f.create([1, 1]);
    const invitations = await f.db.store.system.claimJobs(2, 60, ['invite_signer']);
    const [first, second] = invitations.map(item => item.job);
    if (first?.kind !== 'invite_signer' || second?.kind !== 'invite_signer') throw new Error('Expected two invitations');
    await f.service.runInviteSigner(first);
    // The fixture captures the accepted message before throwing, as SMTP does
    // when a receiver accepts DATA and closes before the final reply arrives.
    f.failMail();
    await expect(f.service.runInviteSigner(second)).rejects.toThrow();
    expect(f.messages).toHaveLength(2);
    const acceptedRecipient = f.messages[1]!.to.email;
    await f.service.voidRequest(f.caller, request.id, 'Trial cancellation', origin);
    await f.service.runInviteSigner(second);
    for (const { job } of await f.db.store.system.claimJobs(10, 60, ['notify_outcome'])) {
      if (job.kind !== 'notify_outcome') throw new Error('Expected outcome');
      await f.service.runNotifyOutcome(job);
    }
    expect(f.messages.some(message => message.to.email === acceptedRecipient && message.text.includes('was cancelled'))).toBe(true);
  } finally {
    await f.db.close();
  }
});
