import { expect, test } from 'vitest';
import { databaseUrl } from '../../store/__tests__/database.js';
import { until } from '../../__tests__/integration-fixture.js';
import { createClient } from '../../../examples/outside-client/client.mjs';
import { SENDER_CONFIRMATION, type OfficeStarted, type SignatureRequest } from '../../contract/index.js';
import { officeFixture, people, refused } from './fixture.js';

const signers = [{ key: 'one', name: 'Ben', email: 'ben@example.com', order: 1 }];
const senderConfirmation = { version: SENDER_CONFIRMATION.version, accepted: true as const, confirmedBy: 'Software' };

test.skipIf(!databaseUrl)('the setting goes from a template or a start to the request, and only what says something shows it', async () => {
  const t = await officeFixture();
  try {
    const client = createClient({ baseUrl: t.base, apiKey: t.account.apiKey });
    const { id: documentId } = await client.uploadPdf(t.f.bytes, 'lease.pdf');
    const template = { documentId, name: 'Lease', title: 'Lease', roles: [{ key: 'tenant', label: 'Tenant', order: 1 }] };
    const plain = await client.createTemplate(template), weekly = await client.createTemplate({ ...template, remindEveryDays: 7 });
    expect(plain).not.toHaveProperty('remindEveryDays');
    expect([weekly.remindEveryDays, (await client.getTemplate(weekly.id)).remindEveryDays]).toEqual([7, 7]);
    // A new version without it has none.
    expect(await client.saveTemplate((await client.createTemplate({ ...template, remindEveryDays: 2 })).id, { ...template, remindEveryDays: null, baseVersion: 1 })).not.toHaveProperty('remindEveryDays');

    const from = (id: string, more = {}) => client.createRequestFromTemplate({ template: { id }, people: [{ role: 'tenant', name: 'Ben', email: 'ben@example.com' }], senderName: 'Sender', send: false, senderConfirmation, ...more });
    const every = (r: SignatureRequest) => 'reminders' in r ? r.reminders : 'absent';
    expect([every(await from(plain.id)), every(await from(weekly.id)), every(await from(weekly.id, { remindEveryDays: 2 })), every(await from(weekly.id, { remindEveryDays: null }))])
      .toEqual(['absent', { everyDays: 7, sent: 0, nextAt: null }, { everyDays: 2, sent: 0, nextAt: null }, 'absent']);
    const direct = (more: object) => client.createRequest({ documentId, title: 'Direct', senderName: 'Sender', send: true, senderConfirmation, signers, ...more });
    for (const remindEveryDays of [0, 31, 2.5, '3']) await expect(direct({ remindEveryDays })).rejects.toMatchObject({ status: 400, code: 'invalid_request' });

    const press = async (start: object) => {
      const { code } = await t.link(people.ann, { start });
      const user = t.use((await (await t.start(code)).json() as { token: string }).token);
      return { user, answer: await user.ok('openOfficeStart') as OfficeStarted };
    };
    const ready = { template: { id: weekly.id }, people: [{ role: 'tenant', name: 'Ben', email: 'ben@example.com' }] };
    for (const [start, expected] of [[ready, 7], [{ ...ready, remindEveryDays: 3 }, 3], [{ ...ready, remindEveryDays: null }, undefined], [{ ...ready, template: { id: plain.id } }, undefined], [{ documentId, title: 'Mine', signers, remindEveryDays: 2 }, 2]] as const) {
      const { answer } = await press(start);
      expect('request' in answer && answer.request.reminders?.everyDays, JSON.stringify(start)).toBe(expected);
    }
    // When something is missing, the form knows it as well.
    const incomplete = await press({ template: { id: weekly.id }, people: [] });
    expect('form' in incomplete.answer && incomplete.answer.form.remindEveryDays).toBe(7);
  } finally { await t.close(); }
}, 45_000);

test.skipIf(!databaseUrl)('what is chosen on the last screen counts, and later it can be stopped and started', async () => {
  const t = await officeFixture();
  try {
    const ann = await t.open();
    const draft = await ann.draft('Reminded');
    expect(draft).not.toHaveProperty('reminders');
    const sent = await ann.ok('sendOfficeRequest', { requestId: draft.id }, { ...ann.seen(draft), remindEveryDays: 2 });
    expect(sent.reminders).toMatchObject({ everyDays: 2, sent: 0 });
    const planned = await until(async () => (await ann.ok('getOfficeRequest', { requestId: draft.id })).reminders.nextAt as string | null || undefined);
    expect(Math.abs(Date.parse(planned) - Date.now() - 2 * 86_400_000)).toBeLessThan(60_000);
    expect((await ann.ok('changeOfficeReminders', { requestId: draft.id }, { everyDays: null })).reminders).toBeNull();
    expect((await ann.ok('changeOfficeReminders', { requestId: draft.id }, { everyDays: 3 })).reminders).toMatchObject({ everyDays: 3, sent: 0, nextAt: expect.any(String) });
    await refused(ann.call('changeOfficeReminders', { requestId: draft.id }, { everyDays: 3, now: true }), 400, 'invalid_request');
    await refused(ann.call('changeOfficeReminders', { requestId: draft.id }, {}), 400, 'invalid_request');
    // Turned off on the screen although the draft had it, and a page from before the upgrade that says nothing.
    for (const [choice, expected] of [[{ remindEveryDays: null }, null], [{}, { everyDays: 3 }]] as const) {
      const document = await ann.ok('uploadOfficeDocument', {}, t.f.bytes);
      const made = await ann.ok('createOfficeDraft', {}, { documentId: document.id, title: 'Another', senderName: 'Example Ltd', signers, remindEveryDays: 3 });
      const correction = await ann.ok('createOfficeDraft', {}, { documentId: document.id, title: 'Corrected', senderName: 'Example Ltd', signers, replaces: made.id });
      expect(correction.reminders).toEqual({ everyDays: 3, sent: 0, nextAt: null });
      const { reminders } = await ann.ok('sendOfficeRequest', { requestId: correction.id }, { ...ann.seen(correction), ...choice });
      if (expected) expect(reminders).toMatchObject(expected); else expect(reminders).toBeNull();
    }
  } finally { await t.close(); }
}, 45_000);
