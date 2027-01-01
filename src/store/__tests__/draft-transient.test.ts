import { beforeEach, expect, it, vi } from 'vitest';
import type { StoredRequest } from '../../contract/index.js';
import { createPostgresStore, SCHEMA_VERSION } from '../index.js';
import { fixture } from '../../http/__tests__/fixture.js';
import { SENDER_CONFIRMATION } from '../../contract/index.js';

const driver = vi.hoisted(() => ({ poolQuery: vi.fn(), connect: vi.fn(), query: vi.fn(), release: vi.fn() }));
vi.mock('pg', () => ({ default: { Pool: class {
  query = driver.poolQuery;
  connect = driver.connect;
  on() {}
  async end() {}
} } }));

beforeEach(() => {
  vi.resetAllMocks();
  driver.poolQuery.mockImplementation(async (sql: string) => ({ rows: sql.includes('rolsuper') ? [{ unsafe: false }]
    : sql.includes('to_regclass') ? [{ present: true }] : [{ version: SCHEMA_VERSION }] }));
  driver.connect.mockResolvedValue({ query: driver.query, release: driver.release, on() {}, removeListener() {} });
});

const body = { documentId: 'doc_' + 'a'.repeat(26), title: 'Agreement', senderName: 'Sender', send: false,
  signers: [{ key: 'one', name: 'Signer', email: 'signer@example.com' }],
  placement: { mode: 'fields', fields: [{ signer: 'one', type: 'signature', page: 1, x: 40, y: 60, width: 160, height: 50 }] },
  senderConfirmation: { version: SENDER_CONFIRMATION.version, accepted: true, confirmedBy: 'Sender' } };
const dbError = (code: string) => Object.assign(new Error('Private database details'), { code });

it.each([
  ['pool acquisition', 'connect', new Error('timeout exceeded when trying to connect')],
  ['closed pool', 'connect', new Error('Cannot use a pool after calling end on the pool')],
  ['query timeout', 'capacity', new Error('Query read timeout')],
  ['connection lost', 'capacity', new Error('Connection terminated unexpectedly')],
  ['serialization', 'insert', dbError('40001')],
  ['deadlock', 'insert', dbError('40P01')],
  ['disk full', 'insert', dbError('53100')],
  ['out of memory', 'insert', dbError('53200')],
  ['configuration limit', 'insert', dbError('53400')],
] as const)('returns retryable HTTP errors for %s and permits replay', async (_, stage, failure) => {
  const store = await createPostgresStore('unused');
  const f = await fixture();
  try {
    if (stage === 'connect') driver.connect.mockRejectedValueOnce(failure);
    driver.query.mockImplementation(async ({ text }: { text: string }) => {
      if (text.includes('pg_try_advisory')) return { rows: [{ acquired: true }] };
      if (text.includes('octet_length(bytes) AS size')) {
        if (stage === 'capacity') throw failure;
        return { rows: [{ size: 100 }] };
      }
      if (text.includes(' AS used')) return { rows: [{ used: '100' }] };
      if (text.includes('SELECT data FROM esign.documents')) return { rows: [{ data: { id: body.documentId, blobKey: 'original', presentedBlobKey: 'presented' } }] };
      if (text.includes(' AS present FROM esign.blobs')) return { rows: [{ present: 2 }] };
      if (stage === 'insert' && text.includes('INSERT INTO esign.requests')) throw failure;
      return { rows: [], rowCount: 1 };
    });
    f.signing.createRequest.mockImplementationOnce(async caller => store.forAccount(caller.accountId, async tx => {
      await tx.getDocument(body.documentId);
      await tx.assertRequestCapacity('presented', 10_000_000);
      const record = { accountId: caller.accountId, request: { id: 'req_' + 'b'.repeat(26), documentId: body.documentId } } as StoredRequest;
      await tx.insertRequest(record);
      return record.request;
    }));
    const call = () => f.call('/v1/signature-requests', { method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': 'draft' }, body: JSON.stringify(body) });
    const answer = await call();
    expect(answer.status).toBe(503);
    expect(answer.headers.get('retry-after')).toBe('5');
    expect(await answer.json()).toMatchObject({ error: { code: 'unavailable' } });
    expect(f.records.size).toBe(0);
    if (stage !== 'connect') {
      expect(driver.query).toHaveBeenCalledWith(expect.objectContaining({ text: 'ROLLBACK' }));
      expect(driver.release).toHaveBeenCalledOnce();
    }
    const code = (failure as NodeJS.ErrnoException).code;
    const log = ['53100', '53200', '53400'].includes(code ?? '') ? f.logger.error : f.logger.warn;
    expect(log).toHaveBeenCalledWith('database_unavailable', expect.objectContaining({ error: failure }));
    if (stage === 'insert') {
      const queries = driver.query.mock.calls.map(([query]) => query.text as string);
      const lock = queries.findIndex(q => q.includes('pg_advisory_xact_lock') && q.includes('esign.document:'));
      const reservation = queries.findIndex(q => q.includes('esign.reservation:'));
      expect(reservation).toBeGreaterThanOrEqual(0);
      expect(lock).toBeGreaterThan(reservation);
      expect(queries.findIndex(q => q.includes('SELECT data FROM esign.documents'))).toBeLessThan(reservation);
      expect(queries.findLastIndex(q => q.includes('SELECT data FROM esign.documents'))).toBeGreaterThan(lock);
    }
    const created = await call();
    expect(created.status).toBe(201);
    expect(await (await call()).json()).toEqual(await created.json());
    expect(f.requests.size).toBe(1);
  } finally { await f.close(); await store.close(); }
});
