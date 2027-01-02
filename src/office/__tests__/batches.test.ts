import pg from 'pg';
import { expect, test } from 'vitest';
import { OFFICE_ROUTES, SENDER_CONFIRMATION_MANY, type OfficeBatchRow, type OfficeRouteName } from '../../contract/index.js';
import { nonexistent } from '../../http/__tests__/access-fixture.js';
import { until } from '../../__tests__/integration-fixture.js';
import { databaseUrl } from '../../store/__tests__/database.js';
import { officeFixture, people, refused, words } from './fixture.js';

const confirmation = { version: SENDER_CONFIRMATION_MANY.version, accepted: true };
async function setup() {
  const t = await officeFixture(), admin = new pg.Client({ connectionString: t.f.db.adminUrl });
  await admin.connect();
  const document = await t.account.client.uploadPdf(t.f.bytes, 'Letter.pdf');
  const template = await t.account.client.createTemplate({ name: 'Yearly letter', documentId: document.id, title: 'Template title', roles: [{ key: 'tenant', label: 'Tenant', order: 1 }],
    placement: { mode: 'fields', fields: [{ signer: 'tenant', type: 'signature', page: 1, x: 50, y: 700, width: 150, height: 40 }] },
    blanks: [{ key: 'flat', label: 'Flat', kind: 'text', required: true, size: 11, boxes: [{ page: 1, x: 50, y: 100, width: 200, height: 20 }] }] });
  const row = (n: number, flat = 'Flat number ' + n) => ({ people: [{ role: 'tenant', name: 'Tenant ' + n, email: `tenant${n}@example.com` }], values: { flat } });
  const sheet = (rows: unknown[]) => ({ template: { id: template.id, version: 1 }, title: 'Your letter', message: 'Hello', senderName: 'Example Lettings', expiresInDays: 20, remindEveryDays: 7, rows });
  return { ...t, admin, template, row, sheet, close: async () => { await admin.end(); await t.close(); } };
}

test.skipIf(!databaseUrl)('somebody checks a table, looks at one document, sends all and follows them', async () => {
  const t = await setup();
  try {
    const ann = await t.open(people.ann, { metadata: { office: 'north' } });
    const wrong = await ann.ok('checkOfficeBatch', {}, t.sheet([t.row(1), t.row(2, ''), { people: [] }]));
    expect(wrong).toMatchObject({ batch: null, wrong: [1, 2], issues: expect.arrayContaining([{ path: 'rows.1.values.flat', message: expect.any(String) }]) });
    expect((await t.admin.query('SELECT 1 FROM esign.batches')).rowCount).toBe(0);
    // A row cannot say anything that the whole table says.
    const { batch, days } = await ann.ok('checkOfficeBatch', {}, t.sheet([t.row(1), { ...t.row(2), title: 'Another', metadata: { office: 'south' } }]));
    expect([batch, days]).toMatchObject([{ status: 'checked', rows: 2, templateName: 'Yearly letter', mine: true, ownerName: 'Ann Sender' }, [{ rows: 2, emails: 2 }]]);
    expect((await ann.ok('listOfficeBatches')).data).toEqual([]);
    const pdf = await ann.call('readOfficeBatchDocument', { batchId: batch.id, row: '2' });
    expect([pdf.status, pdf.headers.get('content-type')]).toEqual([200, 'application/pdf']);
    expect(await words(new Uint8Array(await pdf.arrayBuffer()))).toContain('Flat number 2');
    await refused(ann.call('readOfficeBatchDocument', { batchId: batch.id, row: '3' }), 404, 'not_found');
    await refused(ann.call('readOfficeBatchDocument', { batchId: batch.id, row: '0' }), 400, 'invalid_request');
    expect((await t.admin.query('SELECT 1 FROM esign.documents')).rowCount).toBe(1);

    await refused(ann.call('sendOfficeBatch', { batchId: batch.id }, { contentSha256: 'a'.repeat(64), confirmation }), 409, 'invalid_state');
    await refused(ann.call('sendOfficeBatch', { batchId: batch.id }, { contentSha256: batch.contentSha256, confirmation: { ...confirmation, version: 'old' } }), 400, 'invalid_request');
    const send = () => ann.ok('sendOfficeBatch', { batchId: batch.id }, { contentSha256: batch.contentSha256, confirmation });
    await Promise.all([send(), send()]);
    const done = await until(async () => { const now = await ann.ok('getOfficeBatch', { batchId: batch.id }); return now.batch.status === 'finished' ? now : undefined; });
    expect(done.rows).toMatchObject([1, 2].map(n => ({ row: n, status: 'sent', requestStatus: 'in_progress', names: ['Tenant ' + n], signed: 0, reason: null, content: null })));
    expect(done.batch.history.map(({ action, name }: { action: string; name: string | null }) => [action, name])).toEqual([['confirmed', 'Ann Sender'], ['finished', null]]);
    const request = await ann.ok('getOfficeRequest', { requestId: done.rows[1].requestId });
    expect(request).toMatchObject({ title: 'Your letter', message: 'Hello', senderName: 'Example Lettings', metadata: { office: 'north' }, mine: true, ownerName: 'Ann Sender', reminders: { everyDays: 7 }, batch: { id: batch.id, row: 2 } });
    expect((await ann.ok('listOfficeEvidence', { requestId: request.id }))[0]).toMatchObject({ person: people.ann, statement: { agreedBy: 'Ann Sender', version: confirmation.version } });
    // Nothing to look at any more, because the texts are gone.
    await refused(ann.call('readOfficeBatchDocument', { batchId: batch.id, row: '1' }), 404, 'not_found');

    // Nobody tries this email any more, so the screens offer to send it again. Until then somebody would wait for an answer that cannot come.
    await until(async () => t.f.mail.length === 2 || undefined);
    await until(async () => (await t.admin.query("SELECT 1 FROM esign.jobs WHERE data->>'kind'='invite_signer'")).rowCount === 0 || undefined);
    await t.admin.query("UPDATE esign.requests SET data=jsonb_set(data,'{signerSecrets,0,sentGeneration}','0') WHERE id=$1", [request.id]);
    await t.admin.query("UPDATE esign.batch_rows SET state='failed',reason='invalid_request',request_id=NULL,data=$1 WHERE row=1", [t.row(1)]);
    const now = (await ann.ok('getOfficeBatch', { batchId: batch.id })).rows as OfficeBatchRow[];
    expect(now.map(({ status, undelivered, names, content }) => [status, undelivered, names, content?.values])).toEqual([['failed', false, ['Tenant 1'], { flat: 'Flat number 1' }], ['sent', true, ['Tenant 2'], undefined]]);
    // The texts are only given back to be corrected, and not while a row still waits.
    await t.admin.query("UPDATE esign.batch_rows SET state='waiting',reason=NULL WHERE row=1");
    expect((await ann.ok('getOfficeBatch', { batchId: batch.id })).rows[0]).toMatchObject({ status: 'waiting', content: null });
  } finally { await t.close(); }
}, 90_000);

test.skipIf(!databaseUrl)('a sender sees only their own tables on every route, a manager sees all and can stop them, and only the preparer sends', async () => {
  const t = await setup();
  try {
    const ann = await t.open(people.ann), bob = await t.open(people.bob), boss = await t.open({ id: 'boss', name: 'Boss' }, { role: 'manager' });
    const other = await t.f.account(t.service), stranger = await t.open(people.ann, { role: 'manager' }, other.apiKey);
    const { batch } = await ann.ok('checkOfficeBatch', {}, t.sheet([t.row(1)]));
    const bodies: Partial<Record<OfficeRouteName, unknown>> = { getOfficeBatch: undefined, readOfficeBatchDocument: undefined, sendOfficeBatch: { contentSha256: batch.contentSha256, confirmation }, stopOfficeBatch: undefined, continueOfficeBatch: { confirmation, evenIfSentBefore: false } };
    expect(Object.entries(OFFICE_ROUTES).filter(([, route]) => route.path.includes(':batchId')).map(([name]) => name).sort()).toEqual(Object.keys(bodies).sort());
    for (const [name, body] of Object.entries(bodies) as [OfficeRouteName, unknown][]) for (const by of [bob, stranger]) {
      const answers = await Promise.all([batch.id, nonexistent(batch.id)].map(async batchId => { const answer = await by.call(name, { batchId, row: '1' }, body), { error } = await answer.json() as any; return [answer.status, { ...error, requestId: '' }]; }));
      expect(answers[0], name).toEqual(answers[1]);
      expect(answers[0]![0], name).toBe(404);
    }
    await refused(boss.call('sendOfficeBatch', { batchId: batch.id }, bodies.sendOfficeBatch), 404, 'not_found');
    await ann.ok('sendOfficeBatch', { batchId: batch.id }, bodies.sendOfficeBatch);
    expect((await boss.ok('listOfficeBatches')).data).toMatchObject([{ id: batch.id, mine: false, ownerName: 'Ann Sender' }]);
    expect([(await bob.ok('listOfficeBatches')).data, (await stranger.ok('listOfficeBatches')).data]).toEqual([[], []]);
    await boss.ok('stopOfficeBatch', { batchId: batch.id });
    await refused(boss.call('continueOfficeBatch', { batchId: batch.id }, { confirmation, evenIfSentBefore: false }), 404, 'not_found');
    // Another person in the same browser window has limits of their own.
    for (let n = 0; n < 19; n++) expect((await ann.call('checkOfficeBatch', {}, t.sheet([]))).status).toBe(400);
    await refused(ann.call('checkOfficeBatch', {}, t.sheet([t.row(1)])), 429, 'rate_limited');
    expect((await bob.call('checkOfficeBatch', {}, t.sheet([t.row(1)]))).status).toBe(200);
    // The newest first, and every one of them exactly once.
    await t.admin.query(`INSERT INTO esign.batches(account_id,id,data) SELECT account_id,'bat_'||lpad(n::text,26,'0'),data||jsonb_build_object('id','bat_'||lpad(n::text,26,'0'),'createdAt','2027-01-0'||(n%3+1)||'T00:00:00.000Z') FROM esign.batches,generate_series(1,60) n WHERE id=$1`, [batch.id]);
    const seen: { id: string; createdAt: string }[] = [];
    for (let cursor: string | null = ''; cursor !== null;) { const page = await ann.ok('listOfficeBatches', { query: cursor && '?cursor=' + cursor }) as { data: typeof seen; nextCursor: string | null }; seen.push(...page.data); cursor = page.nextCursor; }
    expect(new Set(seen.map(({ id }) => id)).size).toBe(61);
    expect(seen).toHaveLength(61);
    expect(seen.map(({ createdAt }) => createdAt)).toEqual(seen.map(({ createdAt }) => createdAt).sort().reverse());
  } finally { await t.close(); }
}, 90_000);
