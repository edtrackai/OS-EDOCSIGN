import { expect, test } from 'vitest';
import { until } from '../../__tests__/integration-fixture.js';
import { databaseUrl } from '../../store/__tests__/database.js';
import { confirmation, file, finished, officeFixture, words } from '../../office/__tests__/fixture.js';
import { isCompletionFailed } from '../../lifecycle/evidence-state.js';
import { signFromLink } from '../../../examples/outside-client/client.mjs';
import { giveDevice, giveSignIn, server } from './fixture.js';

test.skipIf(!databaseUrl)('the evidence and the certificate say how a person signed in, and a cancelled request is not taken for a technical fault', async () => {
  const t = await officeFixture({ SIGN_IN: 'email' });
  try {
    const { members, office, store } = t.service, a = t.account.accountId;
    const { memberId } = await members.add(a, { name: 'Ada Lovelace', email: 'ada@example.com', role: 'manager' }, server);
    await giveDevice(store, a, memberId);
    const person = { id: memberId, name: 'Ada Lovelace', email: 'ada@example.com' };
    const user = t.use((await office.openFor(await giveSignIn(store, a, memberId, 'passkey'))).token);
    const make = async (title: string, email: string) => {
      const request = await user.draft(title, [{ key: 'one', name: 'Signer', email, order: 1 }]);
      await user.ok('sendOfficeRequest', { requestId: request.id }, { ...user.seen(request), confirmation });
      return request.id;
    };
    const id = await make('Signed', 'one@example.com');
    await signFromLink(await until(() => t.f.mailbox('one@example.com')));
    await finished(user, id);
    const events = await store.forAccount(a, tx => tx.listEvidence(id)), acted = events.filter(event => event.person);
    expect(acted.map(event => event.type)).toEqual(expect.arrayContaining(['created', 'sent']));
    for (const event of acted) expect(event).toMatchObject({ person, signedInWith: 'passkey', apiKeyId: null });
    for (const event of events.filter(event => !event.person)) expect(event).not.toHaveProperty('signedInWith');
    const text = await words(await file(user, id, 'certificate'));
    expect(text).toContain('Person who signed in to this service with a passkey: “Ada Lovelace” (“ada@example.com”)');
    expect(text).not.toContain('connected software');

    const cancelled = await make('Cancelled', 'two@example.com'), link = await until(() => t.f.mailbox('two@example.com'));
    await user.ok('voidOfficeRequest', { requestId: cancelled }, { reason: 'Sealing failed: we changed our mind' });
    const request = await t.account.client.getRequest(cancelled), ending = (await store.forAccount(a, tx => tx.listEvidence(cancelled))).at(-1)!;
    expect(ending).toMatchObject({ type: 'voided', apiKeyId: null, person, signedInWith: 'passkey' });
    expect(isCompletionFailed(request, ending)).toBe(false);
    // The same words from the operator still mean a fault.
    const { person: _person, signedInWith: _way, ...operator } = ending;
    expect(isCompletionFailed(request, operator)).toBe(true);
    // What the signer sees.
    const [, requestId, token] = /\/sign\/([^#]+)#(?:t=)?(.+)$/.exec(link) ?? [];
    expect(requestId).toBe(cancelled);
    expect(token).toBeTruthy();
  } finally { await t.close(); }
}, 60_000);
