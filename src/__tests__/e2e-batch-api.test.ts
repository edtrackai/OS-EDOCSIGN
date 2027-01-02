import pg from 'pg';
import { expect, it } from 'vitest';
import { verifyWebhook } from '../../examples/outside-client/client.mjs';
import { BatchSchema, CreatedBatchSchema, SENDER_CONFIRMATION_MANY } from '../contract/index.js';
import { databaseUrl } from '../store/__tests__/database.js';
import { integration, until } from './integration-fixture.js';

const senderConfirmation = { version: SENDER_CONFIRMATION_MANY.version, accepted: true, confirmedBy: 'Olga Office' } as const;
const row = (n: number, rent = 900 + n + '.00') => ({ people: [{ role: 'tenant', name: 'Tenant ' + n, email: `tenant${n}@example.com` }], values: { rent }, metadata: { flat: String(n) } });
const rows = (count: number) => Array.from({ length: count }, (_, n) => row(n));

async function setup() {
  const f = await integration(), admin = new pg.Client({ connectionString: f.db.adminUrl });
  await admin.connect();
  const service = await f.start();
  const tenant = async () => {
    const account = await f.account(service), document = await account.client.uploadPdf(f.bytes, 'Letter.pdf');
    const template = await account.client.createTemplate({ name: 'Letter', documentId: document.id, title: 'Yearly letter', roles: [{ key: 'tenant', label: 'Tenant', order: 1 }],
      placement: { mode: 'fields', fields: [{ signer: 'tenant', type: 'signature', page: 1, x: 50, y: 700, width: 150, height: 40 }] },
      blanks: [{ key: 'rent', label: 'Rent', kind: 'money', symbol: '£', required: true, size: 11, boxes: [{ page: 1, x: 50, y: 100, width: 200, height: 20 }] }] });
    return { ...account, template, input: (given: ReturnType<typeof rows>) => ({ template: { id: template.id }, senderName: 'Example Lettings', rows: given, senderConfirmation }) };
  };
  const post = (apiKey: string, body: string, key = 'key-' + Math.random(), path = '/v1/batches') => fetch(f.config.baseUrl + path, { method: 'POST', headers: { authorization: 'Bearer ' + apiKey, 'content-type': 'application/json', 'idempotency-key': key }, body });
  const count = async (table: string) => (await admin.query(`SELECT count(*)::int AS n FROM esign.${table}`)).rows[0].n as number;
  return { f, admin, service, tenant, post, count, close: async () => { await admin.end(); await f.close(); } };
}

it.skipIf(!databaseUrl)('software sends a batch with one call, follows it and gets one event at the end', async () => {
  const { f, admin, tenant, post, count, close } = await setup();
  try {
    const { client, input } = await tenant(), other = await tenant();
    const asked = await client.addWebhook('https://example.com/batches', ['batch.finished', 'request.sent']), silent = await client.addWebhook('https://example.com/requests', ['request.completed']);
    const events = (secret: string) => f.deliveries.flatMap(item => { try { return [verifyWebhook({ secret, ...item })]; } catch { return []; } });

    const checked = CreatedBatchSchema.parse(await client.createBatch({ ...input(rows(3)), check: true }, 'one-key'));
    expect(checked).toEqual({ batch: null, days: [{ rows: 3, emails: 3 }], sentBefore: [] });
    expect([await count('batches'), await count('batch_rows')]).toEqual([0, 0]);
    // The same key still sends, and sends once.
    const made = await client.createBatch(input(rows(3)), 'one-key'), { id } = BatchSchema.parse(made.batch);
    expect(made).toMatchObject({ batch: { status: 'running', rows: 3, counts: { waiting: 3, sent: 0, failed: 0 }, template: { version: 1 } }, days: [{ rows: 3, emails: 3 }] });
    expect(await client.createBatch(input(rows(3)), 'one-key')).toEqual(made);
    await expect(client.createBatch(input(rows(2)), 'one-key')).rejects.toMatchObject({ code: 'idempotency_conflict' });
    expect(await count('batches')).toBe(1);
    const done = await until(async () => { const batch = await client.getBatch(id); return batch.status === 'finished' ? batch : undefined; });
    expect(done).toMatchObject({ counts: { waiting: 0, sent: 3, failed: 0 }, waiting: null, stoppedFor: null, endedAt: expect.any(String) });

    const first = await client.listBatchRows(id, '?limit=2'), rest = await client.listBatchRows(id, '?limit=2&cursor=' + first.nextCursor), all = [...first.data, ...rest.data];
    expect([all.map(({ row }) => row), rest.nextCursor]).toEqual([[1, 2, 3], null]);
    for (const each of all) {
      expect(each).toMatchObject({ status: 'sent', requestStatus: 'in_progress', reason: null });
      // Each one is an ordinary request that says where it comes from, with the metadata of its row.
      expect(await client.getRequest(each.requestId!)).toMatchObject({ status: 'in_progress', batch: { id, row: each.row }, metadata: { flat: String(each.row - 1) } });
    }
    expect((await client.listBatchRows(id, '?status=failed')).data).toEqual([]);
    expect((await client.listRequests()).data.every(request => request.batch?.id === id)).toBe(true);
    for (const query of ['?status=other', '?limit=0', '?limit=101', '?cursor=0', '?cursor=x', '?more=1']) await expect(client.listBatchRows(id, query)).rejects.toMatchObject({ status: 400 });

    const ended = await until(() => events(asked.secret).filter(event => event.type === 'batch.finished').at(0));
    expect(ended.data).toEqual({ batchId: id, status: 'finished', sent: 3, failed: 0, waiting: 0 });
    await until(() => events(asked.secret).filter(event => event.type === 'request.sent').length === 3 || undefined);
    expect(events(asked.secret).filter(event => event.type === 'batch.finished')).toHaveLength(1);
    expect(events(silent.secret)).toEqual([]);
    expect((await client.createBatch({ ...input(rows(2)), check: true })).sentBefore.map(({ row }) => row)).toEqual([1, 2]);

    // Nothing is left to send, and nobody else sees any of it.
    await expect(client.continueBatch(id, senderConfirmation)).rejects.toMatchObject({ code: 'invalid_state' });
    for (const call of [() => other.client.getBatch(id), () => other.client.listBatchRows(id), () => other.client.stopBatch(id), () => other.client.continueBatch(id, senderConfirmation)]) await expect(call()).rejects.toMatchObject({ code: 'not_found' });
    await expect(other.client.createBatch(input(rows(1)))).rejects.toMatchObject({ code: 'not_found' });
    // A row that failed goes out with a new confirmation, which has to be the one for many.
    await admin.query("UPDATE esign.batch_rows SET state='failed',reason='interrupted',request_id=NULL,data=$1 WHERE row=3", [row(7)]);
    await admin.query("DELETE FROM esign.evidence WHERE request_id=$1", [all[2]!.requestId]); await admin.query('DELETE FROM esign.requests WHERE id=$1', [all[2]!.requestId]);
    expect((await post((await tenant()).apiKey, JSON.stringify({}), undefined, `/v1/batches/${id}/continue`)).status).toBe(400);
    await client.continueBatch(id, senderConfirmation);
    await until(async () => (await client.getBatch(id)).counts.sent === 3 || undefined);
    expect((await client.stopBatch(id)).status).toBe('finished');
  } finally { await close(); }
}, 90_000);

it.skipIf(!databaseUrl)('a table with a mistake stores nothing, and says what is wrong in which row', async () => {
  const { tenant, count, close } = await setup();
  try {
    const { client, input } = await tenant(), refused = (given: unknown) => client.createBatch(given as never).then(() => { throw new Error('Was taken'); }, error => error);
    const one = rows(500);
    one[417] = row(417, '1,5');
    expect(await refused(input(one))).toMatchObject({ status: 400, code: 'invalid_request', issueCount: 1, issues: [{ path: 'rows.417.values.rent', message: expect.any(String) }] });
    const many = await refused({ ...input(Array.from({ length: 500 }, (_, n) => row(n, 'x'))), check: true });
    expect([many.issueCount, many.issues.length, many.issues[199].path]).toEqual([500, 200, 'rows.199.values.rent']);
    expect([await count('batches'), await count('batch_rows'), await count('requests')]).toEqual([0, 0, 0]);
  } finally { await close(); }
}, 90_000);

it.skipIf(!databaseUrl)('hostile bodies are refused without storing anything', async () => {
  const { f, tenant, post, count, close } = await setup();
  try {
    const strange: unknown[] = [null, true, 0, -1, 1e308, '', ' ', 'x'.repeat(20_000), '\u0000', '\ud800', [], [[]], {}, { __proto__: null, constructor: 1 }];
    const paths = [['template'], ['template', 'id'], ['senderName'], ['expiresInDays'], ['remindEveryDays'], ['rows'], ['rows', 0], ['rows', 0, 'people'], ['rows', 0, 'people', 0], ['rows', 0, 'people', 0, 'email'], ['rows', 0, 'people', 0, 'role'],
      ['rows', 0, 'values'], ['rows', 0, 'values', 'rent'], ['rows', 0, 'metadata'], ['rows', 0, 'title'], ['rows', 0, 'message'], ['senderConfirmation'], ['senderConfirmation', 'accepted'], ['senderConfirmation', 'version'], ['senderConfirmation', 'confirmedBy'], ['check'], ['unknown'], ['rows', 0, 'send']];
    // What is allowed there, and so is no hostile value.
    const fine = (path: string, value: unknown) => (path === 'remindEveryDays' && value === null) || (path === 'rows.0.message' && (value === '' || value === ' ')) || (path === 'rows.0.metadata' && value && !Array.isArray(value) && typeof value === 'object' && !Object.keys(value).length) || ((path === 'check' || path === 'senderConfirmation.accepted') && value === true);
    let t = await tenant(), calls = 0;
    for (const path of paths) for (const value of strange) {
      const name = path.join('.');
      if (fine(name, value)) continue;
      // Each account may give 60 tables in an hour.
      if (++calls % 60 === 0) t = await tenant();
      const body: any = structuredClone(t.input(rows(1)));
      let at = body;
      for (const key of path.slice(0, -1)) at = at[key];
      at[path.at(-1)!] = value;
      const answer = await post(t.apiKey, JSON.stringify(body)), { error } = await answer.json() as any;
      expect([answer.status, error?.code], name + ' ' + JSON.stringify(value)?.slice(0, 40)).toEqual([400, 'invalid_request']);
    }
    const big = await tenant(), template = { id: big.template.id };
    for (const body of ['{', '[]', 'null', JSON.stringify({ template, rows: Array(501).fill(row(1)), senderName: 'x', senderConfirmation }), JSON.stringify({ rows: Array(60_000).fill(1) }), JSON.stringify({ rows: ['x'.repeat(2_000_001)] }), '{"rows":' + '['.repeat(40_000) + ']'.repeat(40_000) + '}'])
      expect((await post(big.apiKey, body)).status).toBe(400);
    expect([await count('batches'), await count('requests')]).toEqual([0, 0]);
    expect(f.logs.filter(line => JSON.parse(line).level === 'error')).toEqual([]);
    // The limit of tables counts before the body is read.
    for (let n = 0; n < 53; n++) await post(big.apiKey, '{');
    expect((await post(big.apiKey, '{')).status).toBe(429);
  } finally { await close(); }
}, 120_000);

it.skipIf(!databaseUrl)('while tables of 500 rows are checked, single calls are still answered quickly', async () => {
  const { tenant, close } = await setup();
  try {
    const t = await tenant(), other = await tenant(), long = rows(500).map(each => ({ ...each, message: 'A longer text. '.repeat(100) }));
    let busy = true;
    const checks = Promise.all([1, 2, 3].map(() => t.client.createBatch({ ...t.input(long), check: true }))).finally(() => { busy = false; });
    let longest = 0, calls = 0;
    while (busy) { const start = performance.now(); await other.client.getTemplate(other.template.id); longest = Math.max(longest, performance.now() - start); if (++calls > 100) break; }
    await checks;
    expect(longest).toBeLessThan(1000);
  } finally { await close(); }
}, 60_000);
