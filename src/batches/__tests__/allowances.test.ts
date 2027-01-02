import { expect, test } from 'vitest';
import { CreateSignatureRequestSchema, EsignError, SENDER_CONFIRMATION } from '../../contract/index.js';
import type { StoredBatch } from '../../contract/index.js';
import type { EmailAccountTx } from '../../store/index.js';
import { databaseUrl } from '../../store/__tests__/database.js';
import { batchFixture, origin } from './fixture.js';

const DAY = 86_400_000, midnight = '2027-01-05T00:00:00.000Z';
type Fixture = Awaited<ReturnType<typeof batchFixture>>;
const reserve = (f: Fixture, emails: string[], limit: number, share?: 'reminders' | 'batches') => f.store.forAccount(f.accountId, tx => (tx as EmailAccountTx).reserveEmails(emails, f.now().toISOString(), limit, share));
const names = (count: number, name: string) => Array.from({ length: count }, (_, n) => `${name}${n}@example.com`);
/** What a person does in the screens or software does for them: one document, now. */
const single = (f: Fixture, email: string) => f.signing.createRequest(f.caller, CreateSignatureRequestSchema.parse({ documentId: f.document.id, title: 'Single', senderName: 'Sender', signers: [{ key: 'one', name: 'One', email, order: 1 }],
  senderConfirmation: { version: SENDER_CONFIRMATION.version, accepted: true, confirmedBy: 'Sender' }, send: true }), origin);

test.skipIf(!databaseUrl)('on a day when a batch and reminders took all they may, the single document of a person still goes out', async () => {
  const f = await batchFixture({ emails: 20 });
  try {
    const batch = await f.run(f.caller, f.rows(7)), confirmedAt = f.now().toISOString();
    await f.work();
    // Half of 20, two for each document.
    expect(await f.made(batch.id)).toHaveLength(5);
    expect((await f.batches.get(f.caller, batch.id)).batch.waiting).toEqual({ reason: 'email_limit', since: f.now().toISOString(), until: midnight });
    await reserve(f, names(5, 'reminded'), 20, 'reminders');
    // Together they have three quarters now, and neither gets more.
    for (const share of ['reminders', 'batches'] as const) await expect(reserve(f, ['x@example.com'], 20, share)).rejects.toMatchObject({ code: 'email_limit' });
    for (let n = 0; n < 5; n++) await single(f, `urgent${n}@example.com`);
    await f.work(['invite_signer']);
    expect(f.mail.filter(message => message.to.email.startsWith('urgent'))).toHaveLength(5);
    await expect(single(f, 'late@example.com')).rejects.toMatchObject({ code: 'email_limit' });
    // At midnight it goes on by itself.
    expect(await f.query("SELECT due FROM esign.jobs WHERE data->>'kind'='send_batch_row'")).toEqual([{ due: new Date(midnight) }]);
    f.advance(DAY); await f.due(); await f.work();
    const { batch: after } = await f.batches.get(f.caller, batch.id);
    expect([await f.made(batch.id), after.state, after.waiting]).toEqual([[1, 2, 3, 4, 5, 6, 7], 'finished', null]);
    // The evidence of a document that went out a day later says both: when it went out, and when somebody confirmed it.
    const [{ request_id: late }] = await f.query("SELECT request_id FROM esign.batch_rows WHERE row=7") as [{ request_id: string }], events = await f.signing.listEvidence(f.caller, late);
    expect(events.filter(event => event.batch).map(({ type, occurredAt, batch: part }) => [type, occurredAt, part])).toEqual(['created', 'sent'].map(type => [type, f.now().toISOString(), { id: batch.id, row: 7, rows: 7, confirmedAt }]));
    expect(confirmedAt < f.now().toISOString()).toBe(true);
  } finally { await f.close(); }
}, 60_000);

test.skipIf(!databaseUrl)('a landlord who signs every letter gets 16 a day from the batch, and can still get a single document', async () => {
  const f = await batchFixture();
  try {
    const { batch, days } = await f.prepare(f.caller, f.rows(17, 'Lena@example.com'));
    expect(days.map(({ rows }) => rows)).toEqual([16, 1]);
    await f.batches.confirm(f.caller, batch.id, { contentSha256: batch.contentSha256, confirmedBy: 'Olga Office' }, origin);
    await f.work();
    expect(await f.made(batch.id)).toHaveLength(16);
    await expect(reserve(f, ['lena@example.com'], 1000, 'reminders')).rejects.toMatchObject({ code: 'email_limit' });
    expect((await single(f, 'lena@example.com')).status).toBe('in_progress');
    f.advance(DAY); await f.due(); await f.work();
    expect(await f.made(batch.id)).toHaveLength(17);
  } finally { await f.close(); }
}, 90_000);

test.skipIf(!databaseUrl)('what can never go out or would take too long is refused before anything is stored', async () => {
  const f = await batchFixture({ emails: 8, storage: 60_000_000 });
  try {
    await expect(f.prepare(f.caller, f.rows(15))).rejects.toMatchObject({ code: 'invalid_request', issues: [{ path: 'rows', message: expect.stringContaining('8 days') }] });
    // Each one reserves about 4 MB until both have signed.
    await expect(f.prepare(f.caller, f.rows(14))).resolves.toBeTruthy();
    await f.query('INSERT INTO esign.blobs VALUES($1,$2,$3)', [f.accountId, 'large', Buffer.alloc(8_000_000)]);
    await expect(f.prepare(f.caller, f.rows(14))).rejects.toMatchObject({ code: 'storage_limit' });
    await expect(f.prepare(f.caller, f.rows(2))).resolves.toBeTruthy();
  } finally { await f.close(); }
}, 60_000);

test.skipIf(!databaseUrl)('ten batches are sent at the same time at most, and a table that was only checked takes nobody\'s place', async () => {
  const f = await batchFixture();
  try {
    const made: StoredBatch[] = [];
    for (let n = 0; n < 12; n++) made.push((await f.prepare(f.caller, [f.row(n + 1)])).batch);
    const confirm = (batch: StoredBatch) => f.batches.confirm(f.caller, batch.id, { contentSha256: batch.contentSha256, confirmedBy: 'Olga Office' }, origin);
    for (const batch of made.slice(0, 9)) await confirm(batch);
    // Two at the same moment for the last place.
    const last = await Promise.allSettled([confirm(made[9]!), confirm(made[10]!)]);
    expect(last.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(last.find(({ status }) => status === 'rejected')).toMatchObject({ reason: { code: 'batch_limit' } });
    // Pressing again for one that runs is no new one.
    expect((await confirm(made[0]!)).state).toBe('running');
    await f.batches.stop(f.caller, made[0]!.id, origin);
    await confirm(made[11]!);
    const goOn = () => f.batches.continue(f.caller, made[0]!.id, { confirmedBy: 'Olga Office' }, origin);
    await expect(goOn()).rejects.toMatchObject({ code: 'batch_limit' });
    expect((await f.batches.get(f.caller, made[0]!.id)).batch.state).toBe('stopped');
    await f.batches.stop(f.caller, made[1]!.id, origin);
    expect((await goOn()).state).toBe('running');
  } finally { await f.close(); }
}, 60_000);

test.skipIf(!databaseUrl)('a row whose PDF never gets ready is left out after an hour, and does not hold up the others', async () => {
  let slow = false;
  const f = await batchFixture({ storage: 60_000_000, gate: async step => {
    if (slow && step === 'planned' && (await f.query("SELECT 1 FROM esign.batch_rows WHERE row=2 AND state='waiting' AND (SELECT state FROM esign.batch_rows WHERE row=1)='sent'")).length) throw new EsignError('unavailable');
  } });
  try {
    const batch = await f.run(f.caller, f.rows(3)), fill = () => f.query('INSERT INTO esign.blobs VALUES($1,$2,$3)', [f.accountId, 'large', Buffer.alloc(59_000_000)]);
    await f.work(['send_batch_row'], 1);
    // It waited two hours for something else first, and that does not count against the row.
    await fill();
    await f.work(['send_batch_row'], 1); f.advance(7_200_000); await f.due();
    expect((await f.batches.get(f.caller, batch.id)).batch.waiting?.reason).toBe('storage_limit');
    await f.query("DELETE FROM esign.blobs WHERE id='large'");
    slow = true;
    for (let minute = 0; minute < 60; minute++) { expect(await f.work()).toBe(1); await f.due(); f.advance(60_000); }
    expect((await f.batches.get(f.caller, batch.id)).batch).toMatchObject({ state: 'running', waiting: { reason: 'unavailable' } });
    await f.work();
    expect(await f.made(batch.id)).toEqual([1, 3]);
    expect(await f.query("SELECT row,reason FROM esign.batch_rows WHERE state='failed'")).toEqual([{ row: 2, reason: 'unavailable' }]);
    expect((await f.batches.get(f.caller, batch.id)).batch).toMatchObject({ state: 'finished', waiting: null });
    slow = false;
    await f.batches.continue(f.caller, batch.id, { confirmedBy: 'Olga Office' }, origin);
    await f.work();
    expect((await f.made(batch.id)).sort()).toEqual([1, 2, 3]);
  } finally { await f.close(); }
}, 60_000);

test.skipIf(!databaseUrl)('a batch whose last row is left out does not say any more that it waits', async () => {
  const f = await batchFixture({ storage: 40_000_000 });
  try {
    const batch = await f.run(f.caller, f.rows(1));
    await f.query('INSERT INTO esign.blobs VALUES($1,$2,$3)', [f.accountId, 'large', Buffer.alloc(39_000_000)]);
    await f.work();
    expect((await f.batches.get(f.caller, batch.id)).batch.waiting).toMatchObject({ reason: 'storage_limit' });
    await f.query("DELETE FROM esign.blobs WHERE id='large'");
    await f.query("UPDATE esign.batch_rows SET data=jsonb_set(data,'{values,rent}','\"x\"')");
    await f.due(); await f.work();
    expect(await f.batches.get(f.caller, batch.id)).toMatchObject({ batch: { state: 'finished', waiting: null }, counts: { failed: 1 } });
  } finally { await f.close(); }
}, 60_000);

test.skipIf(!databaseUrl)('a fault that is not the fault of a row makes the batch wait, and after three days without any row it stops', async () => {
  const f = await batchFixture({ storage: 40_000_000 });
  try {
    const batch = await f.run(f.caller, f.rows(3)), state = async () => (await f.batches.get(f.caller, batch.id)).batch;
    const fill = () => f.query('INSERT INTO esign.blobs VALUES($1,$2,$3)', [f.accountId, 'large', Buffer.alloc(39_000_000)]), since = f.now().toISOString();
    await fill();
    for (let hour = 0; hour < 5; hour++) { expect(await f.work()).toBe(1); await f.due(); f.advance(3_600_000); }
    expect(await state()).toMatchObject({ state: 'running', waiting: { reason: 'storage_limit', since, until: '2027-01-04T14:00:00.000Z' } });
    expect((await f.batches.get(f.caller, batch.id)).counts).toEqual({ waiting: 3, sent: 0, failed: 0 });
    await f.query("DELETE FROM esign.blobs WHERE id='large'");
    await f.work(['send_batch_row'], 1);
    expect([await f.made(batch.id), (await state()).waiting]).toEqual([[1], null]);
    await fill();
    await f.work();
    // Counted from now, and not from the first time.
    f.advance(3 * DAY - 1); await f.due(); await f.work();
    expect((await state()).state).toBe('running');
    f.advance(1); await f.due(); await f.work();
    expect(await state()).toMatchObject({ state: 'stopped', stoppedFor: 'storage_limit', waiting: null });
    expect([await f.chains(batch.id), f.errors]).toEqual([0, []]);
  } finally { await f.close(); }
}, 60_000);
