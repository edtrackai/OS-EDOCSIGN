import { expect, test } from 'vitest';
import { databaseUrl } from '../../store/__tests__/database.js';
import { SENDER_CONFIRMATION, type OfficeRequest, type Template } from '../../contract/index.js';
import { officeFixture, people, refused } from './fixture.js';

const signer = (key: string, name = 'Signer ' + key) => ({ key, name, email: key + '@example.com', order: 1 });
const box = (signer: string, x: number, more = {}) => ({ signer, type: 'signature', page: 1, x, y: 40, width: 120, height: 40, ...more });
const ask = (signer: string, x: number) => ({ signer, key: 'pets', label: 'Pets', kind: 'text', required: true, size: 11, maxLength: 20, boxes: [{ page: 1, x, y: 100, width: 100, height: 20 }] });
const senderConfirmation = { version: SENDER_CONFIRMATION.version, accepted: true as const, confirmedBy: 'S' };
const asked = (r: OfficeRequest) => r.placement.mode === 'fields' ? [r.placement.fields.length, r.placement.inputs?.map(input => r.signers.find(each => each.id === input.signerId)!.key) ?? []] : r.placement.mode;

test.skipIf(!databaseUrl)('a correction never drops what signers are asked for without a word', async () => {
  const t = await officeFixture();
  try {
    const ann = await t.open(people.ann), first = await ann.draft('First', [signer('a'), signer('b')]);
    await ann.ok('saveOfficePlacement', { requestId: first.id }, { revision: 0, placement: { mode: 'fields', fields: [box('a', 20), box('b', 200), box('a', 20, { type: 'name', y: 200, width: 60, height: 12 })], inputs: [ask('a', 20), ask('b', 200)] } });
    const body = (from: OfficeRequest, signers: unknown[], extra = {}) => ({ documentId: from.documentId, title: 'Corrected', senderName: 'Example Ltd', signers, replaces: from.id, ...extra });
    const correct = async (...input: Parameters<typeof body>): Promise<OfficeRequest> => ann.ok('createOfficeDraft', {}, body(...input));

    const same = await correct(first, [signer('b'), signer('a')]);
    expect(asked(same)).toEqual([3, ['a', 'b']]);
    // Somebody new has no signature box yet. Everything else stays, and it cannot be sent like that.
    const more = await correct(same, [signer('a'), signer('b'), signer('c')]);
    expect(asked(more)).toEqual([3, ['a', 'b']]);
    await refused(ann.call('sendOfficeRequest', { requestId: more.id }, ann.seen(more)), 400, 'invalid_request');
    // A name that is too long for its box is refused instead, and the draft stays.
    await refused(ann.call('createOfficeDraft', {}, body(more, [signer('a', 'Maximiliana Alexandrina von Hohenstein-Langenburg zu Waldeck')])), 400, 'invalid_request');
    const fewer = await correct(more, [signer('b')]);
    expect(asked(fewer)).toEqual([1, ['b']]);
    const upload = await ann.ok('uploadOfficeDocument', {}, t.f.bytes);
    expect(asked(await correct(fewer, [signer('b')], { documentId: upload.id }))).toBe('signature_page');
  } finally { await t.close(); }
}, 45_000);

test.skipIf(!databaseUrl)('a template carries what signers are asked for, and is never used without it', async () => {
  const t = await officeFixture();
  try {
    const { client } = t.account, document = await client.uploadPdf(t.f.bytes, 'test.pdf');
    const made: Template = await client.createTemplate({ name: 'Lease', documentId: document.id, title: 'Lease', roles: [{ key: 'a', label: 'Tenant', order: 1 }], placement: { mode: 'fields', fields: [box('a', 20)], inputs: [ask('a', 20)] } as never });
    const use = { template: { id: made.id }, people: [{ role: 'a', name: 'Ann', email: 'a@example.com' }], senderName: 'S', senderConfirmation };
    const used = await client.createRequestFromTemplate({ ...use, send: false });
    expect(asked(used as never)).toEqual([1, ['a']]);
    for (const more of [{ signaturePage: true }, { extraPeople: [signer('b')] }, { signaturePage: true, extraPeople: [signer('b')] }])
      await expect(client.createRequestFromTemplate({ ...use, ...more })).rejects.toMatchObject({ code: 'invalid_request' });
    await refused(t.send('POST', '/v1/templates', t.account.apiKey, { name: 'N', documentId: document.id, title: 'T', roles: [{ key: 'a', label: 'A' }], placement: { mode: 'fields', fields: [box('a', 20)], inputs: [{ ...ask('a', 20), boxes: [{ page: 2, x: 1, y: 1, width: 100, height: 20 }] }] } }), 400, 'invalid_request');

    // A button brings them too, with a template or with an own PDF.
    for (const start of [{ template: { id: made.id }, people: use.people }, { documentId: document.id, title: 'T', signers: [signer('a')], placement: { mode: 'fields', fields: [box('a', 20)], inputs: [ask('a', 20)] } }]) {
      const ann = await t.open(people.ann, { start });
      expect(asked((await ann.ok('openOfficeStart')).request)).toEqual([1, ['a']]);
    }
  } finally { await t.close(); }
}, 45_000);
