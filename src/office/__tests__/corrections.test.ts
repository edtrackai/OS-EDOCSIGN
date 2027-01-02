import { expect, test } from 'vitest';
import { databaseUrl } from '../../store/__tests__/database.js';
import type { OfficeRequest } from '../../contract/index.js';
import { officeFixture, people, refused } from './fixture.js';

// Correcting a draft puts a new one in its place in one step.
const signer = (key: string, order = 1) => ({ key, name: 'Signer ' + key, email: key + '@example.com', order });
const box = (signer: string, x: number) => ({ signer, type: 'signature', page: 1, x, y: 40, width: 120, height: 40 });

test.skipIf(!databaseUrl)('a correction keeps the reference of the other software and the boxes of everybody who stays', async () => {
  const t = await officeFixture();
  try {
    const ann = await t.open(people.ann, { metadata: { project: '17' } }), later = await t.open(people.ann, { metadata: { project: '99' } });
    const old = await ann.draft('First', [signer('a'), signer('b')]);
    await ann.ok('saveOfficePlacement', { requestId: old.id }, { revision: 0, placement: { mode: 'fields', fields: [box('a', 20), box('b', 200)] } });
    const correct = async (from: OfficeRequest, signers: unknown[], extra = {}): Promise<OfficeRequest> =>
      later.ok('createOfficeDraft', {}, { documentId: from.documentId, title: 'Corrected', senderName: 'Example Ltd', signers, replaces: from.id, ...extra });
    const places = (r: OfficeRequest) => r.placement.mode === 'fields' ? r.placement.fields.map(field => [r.signers.find(each => each.id === field.signerId)!.key, field.x]) : r.placement.mode;

    const swapped = await correct(old, [signer('b', 1), signer('a', 2)]);
    expect([swapped.metadata, swapped.title, swapped.status, places(swapped)]).toEqual([{ project: '17' }, 'Corrected', 'draft', [['a', 20], ['b', 200]]]);
    const gone = await ann.ok('getOfficeRequest', { requestId: old.id }) as OfficeRequest;
    expect([gone.status, gone.sentAt]).toEqual(['voided', null]);
    expect(t.f.mail).toEqual([]);

    const fewer = await correct(swapped, [signer('b')]);
    expect(places(fewer)).toEqual([['b', 200]]);
    // Somebody new has no box yet, so the boxes have to be completed first.
    const more = await correct(fewer, [signer('b'), signer('c')]);
    expect(places(more)).toBe('signature_page');
    await later.ok('saveOfficePlacement', { requestId: more.id }, { revision: 0, placement: { mode: 'fields', fields: [box('b', 200), box('c', 20)] } });
    // A corrected name that no longer fits its box does not stop the correction.
    const named = await correct(more, [signer('b')]);
    await later.ok('saveOfficePlacement', { requestId: named.id }, { revision: named.placementRevision, placement: { mode: 'fields', fields: [box('b', 200), { ...box('b', 20), type: 'name', width: 60, height: 12 }] } });
    const longer = await correct(named, [{ ...signer('b'), name: 'Maximiliana Alexandrina von Hohenstein-Langenburg zu Waldeck' }]);
    expect(places(longer)).toBe('signature_page');
    // Boxes never move to another PDF.
    const upload = await later.ok('uploadOfficeDocument', {}, t.f.bytes);
    const other = await correct(longer, [signer('b'), signer('c')], { documentId: upload.id });
    expect([places(other), other.metadata]).toEqual(['signature_page', { project: '17' }]);
  } finally { await t.close(); }
}, 45_000);

test.skipIf(!databaseUrl)('a document that was sent or deleted is never replaced or cancelled by a draft button', async () => {
  const t = await officeFixture();
  try {
    const ann = await t.open(people.ann), bob = await t.open(people.bob), boss = await t.open({ id: 'boss', name: 'Boss', email: 'boss@example.com' }, { role: 'manager' });
    const draft = await ann.draft('Live');
    const correction = { documentId: draft.documentId, title: 'Late change', senderName: 'Example Ltd', signers: [signer('one')], replaces: draft.id };
    // Only the person who made it. A manager can read it, and still not take it over.
    const bobs = await bob.draft('Other');
    await refused(bob.call('createOfficeDraft', {}, { ...correction, documentId: bobs.documentId }), 404, 'not_found');
    await refused(boss.call('createOfficeDraft', {}, correction), 404, 'not_found');
    expect((await ann.ok('getOfficeRequest', { requestId: draft.id })).status).toBe('draft');

    await ann.ok('sendOfficeRequest', { requestId: draft.id }, ann.seen(draft));
    await refused(ann.call('createOfficeDraft', {}, correction), 409, 'invalid_state');
    await refused(ann.call('voidOfficeRequest', { requestId: draft.id }, { reason: 'Draft deleted', onlyDraft: true }), 409, 'invalid_state');
    expect((await ann.ok('getOfficeRequest', { requestId: draft.id })).status).toBe('in_progress');
    expect((await ann.ok('listOfficeRequests')).data).toHaveLength(1);
    await ann.ok('voidOfficeRequest', { requestId: draft.id }, { reason: 'Really cancelled' });
    await refused(ann.call('createOfficeDraft', {}, correction), 409, 'invalid_state');

    // Sending and correcting at the same moment: exactly one of them happens.
    for (let round = 0; round < 6; round++) {
      const race = await ann.draft('Race ' + round);
      const [sent, corrected] = await Promise.all([ann.call('sendOfficeRequest', { requestId: race.id }, ann.seen(race)),
        ann.call('createOfficeDraft', {}, { ...correction, documentId: race.documentId, title: 'Race corrected', replaces: race.id })]);
      expect([sent.status, corrected.status].sort()).toEqual(sent.status === 200 ? [200, 409] : [201, 409]);
      expect((await ann.ok('getOfficeRequest', { requestId: race.id })).status).toBe(sent.status === 200 ? 'in_progress' : 'voided');
    }
  } finally { await t.close(); }
}, 45_000);
