import pg from 'pg';
import { expect, test } from 'vitest';
import { realIds } from '../../lifecycle/index.js';
import type { BatchRowContent, StoredBatch, StoredRequest } from '../../contract/index.js';
import { deleteRecord } from '../index.js';
import { database, databaseUrl } from './database.js';

const at = '2027-01-02T12:00:00.000Z', content = (name: string): BatchRowContent => ({ people: [{ role: 'tenant', name, email: name + '@example.com' }], metadata: {} });
const day = (n: number) => new Date(Date.parse(at) + n * 86_400_000).toISOString();

async function setup() {
  const db = await database(), admin = new pg.Client({ connectionString: db.adminUrl });
  await admin.connect();
  const account = async () => { const id = realIds.next('account'); await db.store.system.insertAccount({ id, name: 'Account', createdAt: at }); return id; };
  const insert = async (accountId: string, names = ['ada', 'bob'], extra: Partial<StoredBatch> = {}) => {
    const actor = { apiKeyId: realIds.next('apiKey') }, batch: StoredBatch = { id: realIds.next('batch'), accountId, state: 'checked', round: 0, template: { id: realIds.next('template'), version: 1 }, rows: names.length, contentSha256: 'x', senderName: 'Sender',
      preparedBy: actor, sentBefore: [], confirmed: { ...actor, at, ip: null, userAgent: null, agreedBy: 'Sender' }, waiting: null, stoppedFor: null, endedAt: null, createdAt: at, history: [], ...extra };
    await db.store.forAccount(accountId, tx => tx.insertBatch(batch, names.map(name => ({ content: content(name), fingerprint: 'f-' + name }))));
    return batch;
  };
  const request = (accountId: string, batch: StoredRequest['batch'], status = 'in_progress') => {
    const id = realIds.next('request');
    return { id, save: () => admin.query('INSERT INTO esign.requests VALUES($1,$2,$3)', [accountId, id, { accountId, batch, request: { id, documentId: 'x', status, signers: [] }, signerSecrets: [{ signerId: 's', tokenHash: 't', sentGeneration: 0, linkGeneration: 1 }] }]) };
  };
  return { db, admin, account, insert, request, async close() { await admin.end(); await db.close(); } };
}

test.skipIf(!databaseUrl)('one company never reaches the batches and rows of another, and the same row is never two requests', async () => {
  const { db, account, insert, request, close } = await setup();
  try {
    const a = await account(), b = await account(), mine = await insert(a), theirs = await insert(b);
    await db.store.forAccount(a, async tx => {
      expect([await tx.getBatch(theirs.id), await tx.lockBatch(theirs.id), await tx.getBatchRow(theirs.id, 1), await tx.nextBatchRow(theirs.id), await tx.batchStanding(theirs.id), await tx.countBatchRows(theirs.id), await tx.retryBatchRows(theirs.id, at)])
        .toEqual([null, null, null, null, null, { waiting: 0, sent: 0, failed: 0 }, 0]);
      await expect(tx.updateBatch({ ...theirs, accountId: a })).rejects.toThrow('Record not found');
      await expect(tx.updateBatch(theirs)).rejects.toThrow('Account mismatch');
      await expect(tx.endBatchRow(theirs.id, 1, { state: 'failed', reason: 'x' }, at)).rejects.toThrow('Record not found');
      expect([await tx.getBatch(mine.id), await tx.getBatchRow(mine.id, 2), await tx.nextBatchRow(mine.id)]).toEqual([mine, { row: 2, state: 'waiting', requestId: null, reason: null, content: content('bob') }, 1]);
    });
    await expect(db.store.forAccount(a, tx => tx.insertBatch(theirs, []))).rejects.toThrow('Account mismatch');
    const row = { id: mine.id, row: 1, rows: 2, confirmedAt: at };
    await request(a, row).save();
    await expect(request(a, row).save()).rejects.toMatchObject({ code: '23505', constraint: 'requests_batch_idx' });
    // Any other row, and any number of requests without a batch.
    for (const other of [{ ...row, row: 2 }, undefined, undefined]) await request(a, other).save();
    await request(b, row).save();
    // Only what is being sent counts, and nothing of the other company.
    await insert(a, ['cleo'], { state: 'running' }); await insert(a, ['cleo'], { state: 'stopped' }); await insert(b, ['cleo'], { state: 'running' });
    await db.store.forAccount(a, tx => tx.assertBatchStart(2));
    await expect(db.store.forAccount(a, tx => tx.assertBatchStart(1))).rejects.toMatchObject({ code: 'batch_limit' });
    // Whoever asks while another one is just starting waits for it, and then counts it.
    const next = await insert(a, ['dan']);
    let second: Promise<unknown> | undefined;
    await db.store.forAccount(a, async tx => {
      await tx.assertBatchStart(2);
      second = db.store.forAccount(a, other => other.assertBatchStart(2)).then(() => 'allowed', error => error.code);
      await new Promise(resolve => setTimeout(resolve, 300));
      await tx.updateBatch({ ...next, state: 'running' });
    });
    expect(await second).toBe('batch_limit');
  } finally { await close(); }
}, 30_000);

test.skipIf(!databaseUrl)('a row that was sent keeps no names and texts, and only what really did not go out is tried again', async () => {
  const { db, admin, account, insert, request, close } = await setup();
  try {
    const a = await account(), batch = await insert(a, ['ada', 'bob', 'cleo', 'dan', 'eve', 'fay'], { state: 'running' });
    const made = [1, 2, 3].map(row => request(a, { id: batch.id, row, rows: 6, confirmedAt: at }, row === 3 ? 'voided' : 'in_progress'));
    for (const each of made) await each.save();
    await admin.query('INSERT INTO esign.jobs(account_id,id,data,due) VALUES($1,$2,$3,now())', [a, 'j', { kind: 'invite_signer', accountId: a, requestId: made[1]!.id }]);
    await db.store.forAccount(a, async tx => {
      for (const [index, { id }] of made.entries()) await tx.endBatchRow(batch.id, index + 1, { state: 'sent', requestId: id }, at);
      await expect(tx.endBatchRow(batch.id, 1, { state: 'sent', requestId: made[0]!.id }, at)).rejects.toThrow('Record not found');
      await tx.endBatchRow(batch.id, 4, { state: 'failed', reason: 'invalid_request' }, at);
      expect(await tx.getBatchRow(batch.id, 1)).toEqual({ row: 1, state: 'sent', requestId: made[0]!.id, reason: null, content: null });
      expect(await tx.countBatchRows(batch.id)).toEqual({ sent: 3, failed: 1, waiting: 2 });
      // Bob and Cleo were sent theirs and Eve's is waiting in a batch that runs. Ada's email reached nobody, and Dan's row failed.
      expect((await tx.findSentRows(['f-ada', 'f-bob', 'f-cleo', 'f-dan', 'f-eve', 'f-zoe'], at)).map(({ fingerprint }) => fingerprint).sort()).toEqual(['f-bob', 'f-cleo', 'f-eve']);
      expect((await tx.findSentRows(['f-bob', 'f-eve'], day(1))).map(({ fingerprint }) => fingerprint)).toEqual(['f-eve']);
      // Ada's invitation was never accepted, Bob's is still being tried, and Cleo's document was cancelled.
      expect(await tx.retryBatchRows(batch.id, day(1))).toBe(2);
      expect([await tx.getBatchRow(batch.id, 1), await tx.getBatchRow(batch.id, 4)]).toMatchObject([{ state: 'waiting', requestId: made[0]!.id, content: null }, { state: 'waiting', requestId: null, content: content('dan'), reason: null }]);
      expect(await tx.countBatchRows(batch.id)).toEqual({ sent: 2, failed: 0, waiting: 4 });
    });
  } finally { await close(); }
}, 30_000);

test.skipIf(!databaseUrl)('names, addresses and fingerprints go when their time is over, and only then', async () => {
  const { db, admin, account, insert, close } = await setup();
  try {
    const a = await account(), b = await account(), names = ['sent', 'failed', 'waiting'];
    const fill = async (batch: StoredBatch, when = at) => { await db.store.forAccount(batch.accountId, async tx => {
      await tx.endBatchRow(batch.id, 1, { state: 'sent', requestId: 'r' + batch.id }, when);
      await tx.endBatchRow(batch.id, 2, { state: 'failed', reason: 'x' }, when);
    }); return batch.id; };
    const unconfirmed = await insert(a), running = await fill(await insert(a, names, { state: 'running' })), stopped = await fill(await insert(b, names, { state: 'stopped', endedAt: day(5) })), late = await fill(await insert(b, names, { state: 'finished', endedAt: day(5) }), day(5));
    const kept = async (id: string) => (await admin.query('SELECT row,fingerprint IS NOT NULL AS f,data IS NOT NULL AS d FROM esign.batch_rows WHERE batch_id=$1 ORDER BY row', [id])).rows.map(({ f, d }) => (f ? 'f' : '') + (d ? 'd' : '')).join();
    const batches = async () => (await admin.query('SELECT id FROM esign.batches')).rows.map(({ id }) => id).sort();
    await db.store.system.cleanUp(new Date(Date.parse(day(1)) - 1).toISOString());
    expect(await batches()).toEqual([unconfirmed, { id: running }, { id: stopped }, { id: late }].map(({ id }) => id).sort());
    await db.store.system.cleanUp(new Date(Date.parse(day(1)) + 1).toISOString());
    expect(await batches()).toEqual([running, stopped, late].sort());
    expect(await kept(unconfirmed.id)).toBe('');
    await db.store.system.cleanUp(day(30));
    expect([await kept(running), await kept(stopped), await kept(late)]).toEqual(Array(3).fill('f,fd,fd'));
    await db.store.system.cleanUp(day(31));
    // What still has to be sent or was not sent for a while stays longer than what somebody already got.
    expect([await kept(running), await kept(stopped), await kept(late)]).toEqual([',fd,fd', ',fd,fd', 'f,fd,fd']);
    await db.store.system.cleanUp(day(36));
    expect([await kept(running), await kept(stopped), await kept(late)]).toEqual([',fd,fd', ',,', ',,']);
  } finally { await close(); }
}, 30_000);

test.skipIf(!databaseUrl)('an operator deletes a batch with its rows, and a deleted request leaves no fingerprint behind', async () => {
  const { db, admin, account, insert, request, close } = await setup();
  try {
    const a = await account(), batch = await insert(a, ['ada', 'bob'], { state: 'running' }), other = await insert(a), made = request(a, { id: batch.id, row: 1, rows: 2, confirmedAt: at }, 'voided');
    await made.save();
    await db.store.forAccount(a, async tx => { await tx.endBatchRow(batch.id, 1, { state: 'sent', requestId: made.id }, at); await tx.enqueue({ kind: 'send_batch_row', accountId: a, batchId: batch.id, row: 2, round: 0 }); });
    const remove = (kind: 'batch' | 'request', id: string, accountId = a) => deleteRecord(admin, accountId, kind, id, 'Asked for', id, at);
    await expect(remove('batch', batch.id)).rejects.toMatchObject({ code: 'invalid_state' });
    await expect(remove('batch', other.id, realIds.next('account'))).rejects.toMatchObject({ code: 'not_found' });
    await remove('request', made.id);
    // The row still knows that it was sent, so nobody gets it again.
    expect((await admin.query('SELECT state,fingerprint,data FROM esign.batch_rows WHERE batch_id=$1 ORDER BY row', [batch.id])).rows).toEqual([{ state: 'sent', fingerprint: null, data: null }, { state: 'waiting', fingerprint: 'f-bob', data: content('bob') }]);
    await db.store.forAccount(a, async tx => { expect(await tx.retryBatchRows(batch.id, at)).toBe(0); await tx.updateBatch({ ...batch, state: 'stopped' }); });
    await remove('batch', batch.id);
    expect((await admin.query('SELECT DISTINCT batch_id FROM esign.batch_rows')).rows).toEqual([{ batch_id: other.id }]);
    expect((await admin.query('SELECT (SELECT count(*)::int FROM esign.jobs) AS jobs, array_agg(kind ORDER BY kind) AS deleted FROM esign.deletions')).rows).toEqual([{ jobs: 0, deleted: ['batch', 'request'] }]);
  } finally { await close(); }
}, 30_000);
