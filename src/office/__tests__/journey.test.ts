import { expect, test } from 'vitest';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { databaseUrl } from '../../store/__tests__/database.js';
import { until } from '../../__tests__/integration-fixture.js';
import { SENDER_CONFIRMATION, type EvidenceEvent, type OfficeRequest } from '../../contract/index.js';
import { signFromLink, sha256 } from '../../../examples/outside-client/client.mjs';
import { officeFixture, people, confirmation, refused, type OfficeUser } from './fixture.js';

async function words(bytes: Uint8Array) {
  const pdf = await getDocument({ data: new Uint8Array(bytes) }).promise;
  const pages: string[] = [];
  for (let n = 1; n <= pdf.numPages; n++)
    pages.push((await (await pdf.getPage(n)).getTextContent()).items.map(item => 'str' in item ? item.str : '').join(' '));
  return pages.join(' ').replace(/\s+/g, ' ');
}
const finished = (user: OfficeUser, id: string) => until(async () => {
  const r = await user.ok('getOfficeRequest', { requestId: id }) as OfficeRequest;
  return r.status === 'completed' ? r : undefined;
});
async function file(user: OfficeUser, requestId: string, name: string) {
  const response = await user.call('readOfficeFile', { requestId, file: name });
  expect(response.status).toBe(200);
  return new Uint8Array(await response.arrayBuffer());
}

test.skipIf(!databaseUrl)('a person uploads, places, sends and receives signed files that name them', async () => {
  const t = await officeFixture();
  try {
    const ann = await t.open(people.ann, { metadata: { tenancy: '42' } });
    expect(await ann.ok('openOffice')).toMatchObject({ accountName: 'Test account', person: people.ann, role: 'sender' });
    const draft = await ann.draft();
    expect(draft).toMatchObject({ status: 'draft', ownerName: 'Ann Sender', placementRevision: 0, metadata: { tenancy: '42' } });
    const p = { requestId: draft.id };
    const view = await ann.ok('openOfficePlacement', p);
    expect(view).toMatchObject({ revision: 0, title: 'Agreement', pages: [expect.any(Object)] });
    const placement = { mode: 'fields', fields: [{ signer: 'one', type: 'signature', page: 1, x: 50, y: 50, width: 160, height: 50 }] };
    const saved = await ann.ok('saveOfficePlacement', p, { revision: 0, placement });
    expect(saved.revision).toBe(1);

    // What is sent must be what the sender saw.
    await refused(ann.call('sendOfficeRequest', p, ann.seen(draft)), 409, 'placement_changed');
    await refused(ann.call('saveOfficePlacement', p, { revision: 0, placement }), 409, 'placement_changed');
    await refused(ann.call('sendOfficeRequest', p, { ...ann.seen(draft), placementRevision: 1, documentSha256: 'a'.repeat(64) }), 409, 'placement_changed');
    for (const wrong of [undefined, { ...confirmation, accepted: false }, { ...confirmation, version: 'old' }, { ...confirmation, confirmedBy: 'Somebody else' }])
      await refused(ann.call('sendOfficeRequest', p, { ...ann.seen(draft), placementRevision: 1, confirmation: wrong }), 400, 'invalid_request');
    // Other software cannot skip the question either.
    await refused(t.send('POST', `/v1/signature-requests/${draft.id}/send`, t.account.apiKey), 409, 'invalid_state');

    const current = await ann.ok('getOfficeRequest', p) as OfficeRequest;
    expect((await ann.ok('sendOfficeRequest', p, ann.seen(current))).status).toBe('in_progress');
    await refused(ann.call('sendOfficeRequest', p, ann.seen(current)), 409, 'invalid_state');
    await signFromLink(await until(() => t.f.mailbox('signer@example.com')));
    const done = await finished(ann, draft.id);
    for (const name of ['original', 'presented', 'sealed', 'certificate', 'proof'] as const)
      expect(sha256(await file(ann, draft.id, name))).toBe(done.hashes[name]);

    const evidence = await ann.ok('listOfficeEvidence', p) as EvidenceEvent[];
    expect(evidence.find(e => e.type === 'created')).toMatchObject({ person: people.ann, statement: null, apiKeyId: expect.stringMatching(/^key_/) });
    expect(evidence.find(e => e.type === 'placement_changed')).toMatchObject({ person: people.ann, reason: 'Office screens' });
    expect(evidence.find(e => e.type === 'sent')).toMatchObject({ person: people.ann,
      statement: { version: SENDER_CONFIRMATION.version, text: SENDER_CONFIRMATION.statement, agreedBy: 'Ann Sender' } });
    expect(evidence.find(e => e.type === 'signed')).not.toHaveProperty('person');
    const certificate = await words(await file(ann, draft.id, 'certificate'));
    expect(certificate).toContain('Statement accepted with the supplied name Ann Sender');
    expect(certificate).toContain('Person named by the connected software: Ann Sender (ann@example.com)');
  } finally { await t.close(); }
}, 45_000);

test.skipIf(!databaseUrl)('the certificate names the person who pressed Send, not who made the draft', async () => {
  const t = await officeFixture();
  try {
    const document = await t.account.client.uploadPdf(t.f.bytes, 'api.pdf');
    const api = await t.account.client.createRequest({ documentId: document.id, title: 'From software', senderName: 'Example Ltd', send: false,
      signers: [{ key: 'one', name: 'Signer', email: 'signer@example.com', order: 1 }],
      senderConfirmation: { ...confirmation, accepted: true, confirmedBy: 'Software user' } });
    const manager = await t.open(people.bob, { role: 'manager' });
    const draft = await manager.ok('getOfficeRequest', { requestId: api.id }) as OfficeRequest;
    expect(draft.ownerName).toBeNull();
    await manager.ok('sendOfficeRequest', { requestId: api.id }, manager.seen(draft));
    await signFromLink(await until(() => t.f.mailbox('signer@example.com')));
    await finished(manager, api.id);
    const certificate = await words(await file(manager, api.id, 'certificate'));
    expect(certificate).toContain('Statement accepted with the supplied name Bob Sender');
    expect(certificate).toContain('Name recorded with acceptance: Software user');
  } finally { await t.close(); }
}, 45_000);
