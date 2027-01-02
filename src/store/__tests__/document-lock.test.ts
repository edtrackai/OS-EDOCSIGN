import pg from 'pg';
import { expect, it, vi } from 'vitest';
import { databaseUrl } from './database.js';
import { integration } from '../../__tests__/integration-fixture.js';
import { deleteRecord } from '../index.js';
import { SENDER_CONFIRMATION } from '../../contract/index.js';

async function setup(send: boolean) {
  const f = await integration();
  const admin = new pg.Client({ connectionString: f.db.adminUrl });
  const deleter = new pg.Client({ connectionString: f.db.adminUrl, application_name: 'document_deletion_test' });
  try {
    await admin.connect();
    await deleter.connect();
    const service = await f.start(false);
    const { accountId, client, apiKey } = await f.account(service);
    const document = await client.uploadPdf(f.bytes, 'test.pdf');
    const create = () => fetch(f.config.baseUrl + '/v1/signature-requests', { method: 'POST', headers: {
      authorization: 'Bearer ' + apiKey, 'content-type': 'application/json', 'idempotency-key': 'concurrent-creation',
    }, body: JSON.stringify({ documentId: document.id, title: 'Request', senderName: 'Sender', send,
      signers: [{ key: 'one', name: 'Signer', email: 'signer@example.com' }],
      senderConfirmation: { version: SENDER_CONFIRMATION.version, accepted: true, confirmedBy: 'Sender' } }) });
    const erase = () => deleteRecord(deleter, accountId, 'document', document.id, 'Test', document.id, new Date().toISOString());
    const waitForLock = (application: string, query: string) => vi.waitFor(async () => {
      await admin.query('SELECT pg_stat_clear_snapshot()');
      const result = await admin.query("SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND application_name=$1 AND wait_event_type='Lock' AND query LIKE $2", [application, query]);
      expect(result.rowCount).toBeGreaterThan(0);
    }, { timeout: 2000, interval: 25 });
    return { admin, accountId, document, create, erase, waitForLock, async close() { await deleter.end(); await admin.end(); await f.close(); } };
  } catch (error) { await deleter.end(); await admin.end(); await f.close(); throw error; }
}

async function notFound(response: Response, admin: pg.Client) {
  expect(response.status).toBe(404);
  expect(await response.json()).toMatchObject({ error: { code: 'not_found' } });
  expect((await admin.query('SELECT count(*)::int AS n FROM esign.requests')).rows[0].n).toBe(0);
  expect((await admin.query("SELECT count(*)::int AS n FROM esign.idempotency WHERE id='http:concurrent-creation'" )).rows[0].n).toBe(0);
}

it.skipIf(!databaseUrl).each([false, true])('returns not_found if deletion completes before the capacity check (send %s)', async send => {
  const f = await setup(send);
  try {
    await f.admin.query('BEGIN');
    await f.admin.query("SELECT pg_advisory_xact_lock(hashtextextended('esign.reservation:' || $1,0))", [f.accountId]);
    const creation = f.create();
    void creation.catch(() => {});
    try {
      await f.waitForLock('integration-service', '%esign.reservation:%');
      await f.erase();
    } finally { await f.admin.query('ROLLBACK'); }
    await notFound(await creation, f.admin);
  } finally { await f.close(); }
}, 15_000);

it.skipIf(!databaseUrl).each([false, true])('returns not_found when deletion wins the document lock after capacity (send %s)', async send => {
  const f = await setup(send);
  try {
    await f.admin.query('BEGIN');
    await f.admin.query('SELECT id FROM esign.documents WHERE account_id=$1 AND id=$2 FOR UPDATE', [f.accountId, f.document.id]);
    const deletion = f.erase();
    void deletion.catch(() => {});
    let creation: Promise<Response> | undefined;
    try {
      await f.waitForLock('document_deletion_test', '%SELECT data FROM esign.documents%');
      creation = f.create();
      void creation.catch(() => {});
      await f.waitForLock('integration-service', '%esign.document:%');
    } finally { await f.admin.query('ROLLBACK'); await deletion; }
    await notFound(await creation!, f.admin);
  } finally { await f.close(); }
}, 15_000);

it.skipIf(!databaseUrl).each([false, true])('keeps a created request when creation wins the document lock (send %s)', async send => {
  const f = await setup(send);
  try {
    await f.admin.query('BEGIN');
    await f.admin.query('LOCK TABLE esign.requests IN SHARE MODE');
    const creation = f.create();
    void creation.catch(() => {});
    let deletion: Promise<unknown> | undefined;
    try {
      await f.waitForLock('integration-service', '%INSERT INTO esign.requests%');
      deletion = f.erase();
      void deletion.catch(() => {});
      await f.waitForLock('document_deletion_test', '%esign.document:%');
    } finally { await f.admin.query('ROLLBACK'); }
    const response = await creation;
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ status: send ? 'in_progress' : 'draft' });
    await expect(deletion!).rejects.toMatchObject({ code: 'invalid_state' });
    expect((await f.admin.query('SELECT count(*)::int AS n FROM esign.documents')).rows[0].n).toBe(1);
    expect((await f.admin.query('SELECT count(*)::int AS n FROM esign.requests')).rows[0].n).toBe(1);
  } finally { await f.close(); }
}, 15_000);

it.skipIf(!databaseUrl)('returns not_found when a stored file disappears after capacity checking', async () => {
  const f = await setup(false);
  try {
    await f.admin.query('BEGIN');
    await f.admin.query("SELECT pg_advisory_xact_lock(hashtextextended('esign.document:' || $1 || '.' || $2,0))", [f.accountId, f.document.id]);
    const creation = f.create();
    void creation.catch(() => {});
    try {
      await f.waitForLock('integration-service', '%esign.document:%');
      const record = (await f.admin.query('SELECT data FROM esign.documents WHERE id=$1', [f.document.id])).rows[0].data;
      await f.admin.query('DELETE FROM esign.blobs WHERE account_id=$1 AND id=$2', [f.accountId, record.presentedBlobKey]);
      await f.admin.query('COMMIT');
    } finally { await f.admin.query('ROLLBACK'); }
    await notFound(await creation, f.admin);
  } finally { await f.close(); }
}, 15_000);
