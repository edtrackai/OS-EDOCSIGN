import pg from 'pg';
import { expect, test } from 'vitest';
import { databaseUrl } from '../../store/__tests__/database.js';
import { OFFICE_ROUTES, type OfficeRequest, type OfficeRouteName } from '../../contract/index.js';
import { officeFixture, people, refused } from './fixture.js';
import { nonexistent } from '../../http/__tests__/access-fixture.js';

const placement = { mode: 'signature_page' };
/** Every route that names a request, with a body that would be accepted from its owner. */
const bodies = {
  getOfficeRequest: () => undefined,
  openOfficePlacement: () => undefined,
  saveOfficePlacement: () => ({ revision: 0, placement }),
  sendOfficeRequest: (r, seen) => seen(r),
  resendOfficeRequest: () => undefined,
  changeOfficeReminders: () => ({ everyDays: 3 }),
  voidOfficeRequest: () => ({ reason: 'Not needed' }),
  listOfficeEvidence: () => undefined,
  readOfficeFile: () => undefined,
} satisfies Partial<Record<OfficeRouteName, (r: OfficeRequest, seen: (r: OfficeRequest) => unknown) => unknown>>;

test.skipIf(!databaseUrl)('a sender reaches only their own records on every route, and a manager reaches all of the account', async () => {
  const t = await officeFixture();
  try {
    const withId = Object.entries(OFFICE_ROUTES).filter(([, route]) => route.path.includes(':requestId')).map(([name]) => name);
    expect(withId.sort()).toEqual(Object.keys(bodies).sort());
    const ann = await t.open(people.ann), bob = await t.open(people.bob);
    const boss = await t.open({ id: 'boss', name: 'Boss', email: 'boss@example.com' }, { role: 'manager' });
    // Same id and email, but in another company.
    const other = await t.f.account(t.service);
    const stranger = await t.open(people.ann, { role: 'manager' }, other.apiKey);
    const mine = await ann.draft('Ann 1'), bobs = await bob.draft('Bob 1');
    const document = await t.account.client.uploadPdf(t.f.bytes, 'api.pdf');
    const machine = await t.account.client.createRequest({ documentId: document.id, title: 'Machine', senderName: 'Example Ltd', send: false,
      signers: [{ key: 'one', name: 'Signer', email: 'signer@example.com', order: 1 }],
      senderConfirmation: { version: ann.seen(mine).confirmation.version, accepted: true, confirmedBy: 'Software user' } });

    for (const [name, body] of Object.entries(bodies) as [keyof typeof bodies, (r: OfficeRequest, seen: (r: OfficeRequest) => unknown) => unknown][]) {
      const params = (requestId: string) => ({ requestId, file: 'original' });
      for (const [user, id] of [[bob, mine.id], [ann, bobs.id], [ann, machine.id], [stranger, mine.id], [boss, nonexistent(mine.id)]] as const)
        await refused(user.call(name, params(id), body(mine, ann.seen)), 404, 'not_found');
    }
    // Not even while somebody works on the record: waiting for it would tell that it exists.
    const admin = new pg.Client({ connectionString: t.f.db.adminUrl });
    await admin.connect();
    try {
      await admin.query('BEGIN');
      await admin.query('SELECT 1 FROM esign.requests WHERE id=$1 FOR UPDATE', [mine.id]);
      const started = Date.now();
      await refused(bob.call('voidOfficeRequest', { requestId: mine.id }, { reason: 'Not needed' }), 404, 'not_found');
      expect(Date.now() - started).toBeLessThan(2000);
    } finally { await admin.query('ROLLBACK'); await admin.end(); }
    // Nobody can build a request on a file somebody else uploaded.
    const draft = { title: 'Borrowed', senderName: 'Example Ltd', signers: [{ key: 'one', name: 'Signer', email: 'signer@example.com', order: 1 }] };
    for (const [user, id] of [[bob, mine.documentId], [ann, machine.documentId], [stranger, mine.documentId]] as const)
      await refused(user.call('createOfficeDraft', {}, { ...draft, documentId: id }), 404, 'not_found');

    const titles = async (user: typeof ann, query = '') => ((await user.ok('listOfficeRequests', { query })).data as OfficeRequest[]).map(r => r.title).sort();
    expect(await titles(ann)).toEqual(['Ann 1']);
    expect(await titles(bob)).toEqual(['Bob 1']);
    expect(await titles(boss)).toEqual(['Ann 1', 'Bob 1', 'Machine']);
    expect(await titles(stranger)).toEqual([]);
    // A page marker belongs to the person it was given to.
    await ann.draft('Ann 2'); await bob.draft('Bob 2');
    const first = await ann.ok('listOfficeRequests', { query: '?limit=1' });
    expect(first.data.map((r: OfficeRequest) => r.title)).toEqual(['Ann 2']);
    const next = '?limit=1&cursor=' + encodeURIComponent(first.nextCursor);
    expect(await titles(ann, next)).toEqual(['Ann 1']);
    await refused(bob.call('listOfficeRequests', { query: next }), 400, 'invalid_request');
    await refused(boss.call('listOfficeRequests', { query: next }), 400, 'invalid_request');
    expect((await boss.ok('getOfficeRequest', { requestId: mine.id })).ownerName).toBe('Ann Sender');
    expect([(await boss.ok('getOfficeRequest', { requestId: mine.id })).mine, (await ann.ok('getOfficeRequest', { requestId: mine.id })).mine]).toEqual([false, true]);
    // The statement is from the person who sends, not from the one who made the draft.
    await boss.ok('sendOfficeRequest', { requestId: mine.id }, boss.seen(mine));
    const sent = (await boss.ok('listOfficeEvidence', { requestId: mine.id })).find((event: { type: string }) => event.type === 'sent');
    expect([sent.statement.agreedBy, sent.person.id]).toEqual(['Boss', 'boss']);
  } finally { await t.close(); }
}, 45_000);

test.skipIf(!databaseUrl)('two people who pick the same retry key never get each other’s answer', async () => {
  const t = await officeFixture();
  try {
    const ann = await t.open(people.ann), bob = await t.open(people.bob);
    const [a, b] = [await ann.ok('uploadOfficeDocument', {}, t.f.bytes, 'same'), await bob.ok('uploadOfficeDocument', {}, t.f.bytes, 'same')];
    expect(a.id).not.toBe(b.id);
    expect((await ann.ok('uploadOfficeDocument', {}, t.f.bytes, 'same')).id).toBe(a.id);
    const body = (documentId: string) => ({ documentId, title: 'Same', senderName: 'Example Ltd', signers: [{ key: 'one', name: 'Signer', email: 'signer@example.com', order: 1 }] });
    const first = await ann.ok('createOfficeDraft', {}, body(a.id), 'same-draft');
    expect((await ann.ok('createOfficeDraft', {}, body(a.id), 'same-draft')).id).toBe(first.id);
    await refused(bob.call('createOfficeDraft', {}, body(a.id), 'same-draft'), 404, 'not_found');
    expect((await bob.ok('createOfficeDraft', {}, body(b.id), 'same-draft')).ownerName).toBe('Bob Sender');
  } finally { await t.close(); }
}, 45_000);
