import { randomUUID } from 'node:crypto';
import { request } from 'node:http';
import pg from 'pg';
import { expect, test } from 'vitest';
import { databaseUrl } from '../../store/__tests__/database.js';
import { until } from '../../__tests__/integration-fixture.js';
import { ACCOUNT_ROUTES, API_ROUTES, SENDER_CONFIRMATION, type ApiRouteName, type ApiScope, type CustomerAccount } from '../../contract/index.js';
import { createClient, signFromLink } from '../../../examples/outside-client/client.mjs';
import { officeFixture, people, refused, words, finished, file } from './fixture.js';

const everything: ApiScope[] = ['documents:write', 'documents:read', 'requests:write', 'requests:read', 'webhooks:manage', 'templates:read', 'templates:write', 'sessions:create', 'sessions:create_manager', 'accounts:manage', 'look:manage'];

/** Two pieces of software that use the same signing service, each with one key for all its customers. */
async function products() {
  const t = await officeFixture();
  const admin = new pg.Client({ connectionString: t.f.db.adminUrl });
  await admin.connect();
  async function product(name: string) {
    const account = await t.service.keys.createAccount(name);
    const key = await t.service.keys.createKey({ accountId: account.id, label: name, scopes: everything, expiresAt: null });
    const as = (customer?: string) => createClient({ baseUrl: t.base, apiKey: key.plaintext, ...(customer === undefined ? {} : { account: customer }) });
    const open = async (customer: string, person = people.ann as { id: string; name: string; email?: string | null }, role: 'sender' | 'manager' = 'sender') => {
      const { url } = await as(customer).createOfficeLink(person, { role });
      const code = new URLSearchParams(new URL(url).hash.slice(1)).get('c')!;
      return { code, async user() { return t.use((await (await t.start(code)).json() as { token: string }).token); } };
    };
    return { accountId: account.id, apiKey: key.plaintext, apiKeyId: key.apiKeyId, as, open };
  }
  return { t, admin, product, async close() { await admin.end(); await t.close(); } };
}
async function call(base: string, name: ApiRouteName, apiKey: string, headers: [string, string][] = []) {
  const route = API_ROUTES[name], id = 'a'.repeat(26);
  const path = route.path.replace(':documentId', 'doc_' + id).replace(':requestId', 'req_' + id).replace(':endpointId', 'whe_' + id).replace(':templateId', 'tpl_' + id).replace(':file', 'sealed').replace(':accountReference', 'customer-1');
  const body = name === 'uploadDocument' ? '%PDF-1.7' : route.method === 'POST' || route.method === 'PUT' ? '{}' : undefined;
  return fetch(base + path, { method: route.method, ...(body === undefined ? {} : { body }),
    headers: [['authorization', 'Bearer ' + apiKey], ['idempotency-key', randomUUID()], ...(body === undefined ? [] : [['content-type', name === 'uploadDocument' ? 'application/pdf' : 'application/json'] as [string, string]]), ...headers] });
}

test.skipIf(!databaseUrl)('a product key works only in an account that the call names, on every route', async () => {
  const { t, admin, product, close } = await products();
  try {
    const one = await product('Product one');
    await one.as().saveAccount('customer-1', 'First customer');
    const before = (await admin.query('SELECT count(*)::int AS n FROM esign.office_sessions')).rows[0].n;
    for (const name of Object.keys(API_ROUTES) as ApiRouteName[]) {
      await admin.query('DELETE FROM esign.rate_limits');
      if (ACCOUNT_ROUTES.has(name)) {
        const renamed = await fetch(t.base + API_ROUTES[name].path.replace(':accountReference', 'customer-1'), { method: API_ROUTES[name].method, ...(name === 'getAccount' || name === 'reopenAccount' ? {} : { body: name === 'saveAccount' ? '{"name":"Another name"}' : '{"requests":"cancel"}' }),
          headers: { authorization: 'Bearer ' + one.apiKey, 'content-type': 'application/json', 'x-signing-account': 'customer-1' } });
        await refused(renamed, 400, 'invalid_request');
        expect((await admin.query("SELECT 1 FROM esign.accounts WHERE data->>'name'='Another name' UNION ALL SELECT 1 FROM esign.closures")).rowCount).toBe(0);
        continue;
      }
      await refused(call(t.base, name, one.apiKey), 400, 'account_required');
      await refused(call(t.base, name, one.apiKey, [['x-signing-account', 'customer-2']]), 404, 'account_unknown');
      // Two headers arrive as one text with a comma in it.
      for (const wrong of [[''], ['customer-1', 'customer-2'], ['../customer-1'], ['customer 1'], ['-'], ['a'.repeat(129)]])
        await refused(call(t.base, name, one.apiKey, wrong.map(value => ['x-signing-account', value])), 400, 'invalid_request');
      // A key of one single account cannot choose another.
      for (const value of ['customer-1', one.accountId, t.account.accountId, ''])
        await refused(call(t.base, name, t.account.apiKey, [['x-signing-account', value]]), 403, 'insufficient_scope');
    }
    expect((await admin.query('SELECT count(*)::int AS n FROM esign.office_sessions')).rows[0].n).toBe(before);
    // Nothing of the product's own account was ever used.
    for (const table of ['documents', 'requests', 'endpoints', 'office_sessions', 'templates'])
      expect((await admin.query(`SELECT 1 FROM esign.${table} WHERE account_id=$1`, [one.accountId])).rowCount, table).toBe(0);
    // The key still needs the scope of what it asks for.
    const narrow = await t.service.keys.createKey({ accountId: one.accountId, label: 'Screens only', scopes: ['accounts:manage', 'sessions:create'], expiresAt: null });
    await refused(call(t.base, 'listRequests', narrow.plaintext, [['x-signing-account', 'customer-1']]), 403, 'insufficient_scope');
    await refused(t.send('POST', '/v1/office-sessions', t.account.apiKey, { person: people.ann, accountReference: 'customer-1' }), 400, 'invalid_request');
    for (const path of ['..%2Fcustomer-1', 'a%20b', 'a%2Fb', '-a', 'a'.repeat(129)])
      expect((await t.send('PUT', '/v1/accounts/' + path, one.apiKey, { name: 'Wrong' })).status, path).toBe(400);
    for (const body of [{}, { name: '' }, { name: 'a'.repeat(201) }, { name: 'Two\nlines' }, { name: 'Good', accountId: t.account.accountId }])
      await refused(t.send('PUT', '/v1/accounts/customer-1', one.apiKey, body), 400, 'invalid_request');
  } finally { await close(); }
}, 60_000);

test.skipIf(!databaseUrl)('two products may use the same reference, and neither they nor their customers see each other', async () => {
  const { t, admin, product, close } = await products();
  try {
    const one = await product('Product one'), two = await product('Product two');
    // Ten servers of one product make the same new customer at once: one account.
    const made = await Promise.all(Array.from({ length: 10 }, () => one.as().saveAccount('customer-1', 'First customer')));
    expect(new Set(made.map(account => account.id)).size).toBe(1);
    expect(made[0]).toEqual({ id: expect.stringMatching(/^acc_/), reference: 'customer-1', name: 'First customer', createdAt: expect.any(String) });
    expect((await admin.query("SELECT 1 FROM esign.accounts WHERE data->>'name'='First customer'")).rowCount).toBe(1);
    await expect(two.as('customer-1').listRequests()).rejects.toMatchObject({ status: 404, code: 'account_unknown' });
    const foreign = await two.as().saveAccount('customer-1', 'Somebody else');
    const neighbour = await one.as().saveAccount('customer-2', 'Neighbour');
    expect(new Set([made[0]!.id, foreign.id, neighbour.id, one.accountId, two.accountId]).size).toBe(5);

    const ann = await (await one.open('customer-1')).user();
    const draft = await ann.draft('Only for the first customer');
    const webhook = await one.as('customer-1').addWebhook('https://example.com/hook', ['request.completed']);
    expect((await ann.ok('openOffice')).accountName).toBe('First customer');
    expect((await one.as('customer-1').getRequest(draft.id)).title).toBe('Only for the first customer');
    // The same person id, as a manager, in every account next to it.
    for (const [which, customer] of [[two, 'customer-1'], [one, 'customer-2']] as const) {
      const manager = await (await which.open(customer, people.ann, 'manager')).user();
      expect((await manager.ok('listOfficeRequests')).data).toEqual([]);
      await refused(manager.call('getOfficeRequest', { requestId: draft.id }), 404, 'not_found');
      await refused(manager.call('voidOfficeRequest', { requestId: draft.id }, { reason: 'Not mine' }), 404, 'not_found');
      const client = which.as(customer);
      expect((await client.listRequests()).data).toEqual([]);
      expect(await client.listWebhooks()).toEqual([]);
      for (const attempt of [() => client.getRequest(draft.id), () => client.getDocument(draft.documentId), () => client.voidRequest(draft.id, 'Not mine'), () => client.deleteWebhook(webhook.id)])
        await expect(attempt()).rejects.toMatchObject({ status: 404, code: 'not_found' });
      expect(await client.endOfficeSessions('ann')).toEqual({ ended: 1 });
    }
    await ann.ok('getOfficeRequest', { requestId: draft.id });

    // Ending a person's sessions, a new role and a new key all stay inside the named account.
    expect(await one.as('customer-1').endOfficeSessions('ann')).toEqual({ ended: 1 });
    await refused(ann.call('openOffice'), 401, 'office_session_ended');
    const renewed = await t.service.keys.createKey({ accountId: one.accountId, label: 'Next key', scopes: everything, expiresAt: null });
    expect((await createClient({ baseUrl: t.base, apiKey: renewed.plaintext, account: 'customer-1' }).getRequest(draft.id)).id).toBe(draft.id);
  } finally { await close(); }
}, 60_000);

test.skipIf(!databaseUrl)('a product key that stops working ends the sessions in all its customers, and no others', async () => {
  const { t, admin, product, close } = await products();
  try {
    const one = await product('Product one'), two = await product('Product two');
    for (const each of [one, two]) for (const customer of ['customer-1', 'customer-2']) await each.as().saveAccount(customer, customer);
    const users = [await (await one.open('customer-1')).user(), await (await one.open('customer-2')).user()];
    const unopened = await one.open('customer-2', people.bob);
    const other = await (await two.open('customer-1')).user();
    for (const user of [...users, other]) await user.ok('openOffice');
    const expires = (value: string | null) => admin.query("UPDATE esign.keys SET data=jsonb_set(data,'{expiresAt}',$2::jsonb) WHERE id=$1", [one.apiKeyId, JSON.stringify(value)]);
    await expires(new Date(Date.now() - 1000).toISOString());
    for (const user of users) await refused(user.call('openOffice'), 401, 'office_session_ended');
    await expires(null);
    for (const user of users) await user.ok('openOffice');
    expect(await t.service.keys.revokeKey(one.accountId, one.apiKeyId)).toBe(true);
    for (const user of users) await refused(user.call('openOffice'), 401, 'office_session_ended');
    await refused(t.start(unopened.code), 401, 'office_session_ended');
    await expect(one.as('customer-1').listRequests()).rejects.toMatchObject({ status: 401 });
    await other.ok('openOffice');
  } finally { await close(); }
}, 60_000);

test.skipIf(!databaseUrl)('one busy customer does not use up the calls of the others', async () => {
  const { t, product, close } = await products();
  try {
    const one = await product('Product one');
    for (const customer of ['customer-1', 'customer-2']) await one.as().saveAccount(customer, customer);
    const status = async (apiKey: string, headers: [string, string][]) => {
      const response = await call(t.base, 'listWebhookEndpoints', apiKey, headers);
      await response.arrayBuffer();
      return response.status;
    };
    // The window of a minute can end in between, so more than one minute's worth is sent.
    const many = async (apiKey: string, headers: [string, string][], calls = 250) => {
      const answers: number[] = [];
      while (answers.length < calls) answers.push(...await Promise.all(Array.from({ length: 25 }, () => status(apiKey, headers))));
      return answers;
    };
    // More than the whole product may make in a minute: what is refused does not count for the others.
    const busy = await many(one.apiKey, [['x-signing-account', 'customer-1']], 900);
    expect(busy.slice(0, 100)).toEqual(Array(100).fill(200));
    expect(busy).toContain(429);
    expect(await status(one.apiKey, [['x-signing-account', 'customer-2']])).toBe(200);
    // A key of one account keeps its own limit.
    expect(await many(t.account.apiKey, [])).toContain(429);
  } finally { await close(); }
}, 60_000);

/** A call that has been checked and waits for the rest of its body. */
function halfSent(base: string, method: string, path: string, apiKey: string, customer: string | undefined, body: string | Uint8Array) {
  const bytes = Buffer.from(body), half = Math.floor(bytes.length / 2);
  const req = request(base + path, { method, headers: { authorization: 'Bearer ' + apiKey, 'idempotency-key': randomUUID(), 'content-length': bytes.length,
    'content-type': typeof body === 'string' ? 'application/json' : 'application/pdf', ...(customer === undefined ? {} : { 'x-signing-account': customer }) } });
  const answer = new Promise<number>((resolve, reject) => {
    req.once('response', response => { response.resume(); response.once('end', () => resolve(response.statusCode!)); });
    req.once('error', reject);
  });
  void answer.catch(() => {});
  req.write(bytes.subarray(0, half));
  return { answer, finish() { req.end(bytes.subarray(half)); return answer; }, close() { req.destroy(); } };
}

/** Waits until so many calls have passed the check of their key. */
const counted = (admin: pg.Client, calls: number) => until(async () =>
  (await admin.query("SELECT coalesce(sum(hits),0)::int AS n FROM esign.rate_limits WHERE id ~ '^api-key:[0-9a-f]{64}$'")).rows[0].n >= calls || undefined);

test.skipIf(!databaseUrl)('a call that is still being sent when its key is revoked does nothing', async () => {
  const { t, admin, product, close } = await products();
  const calls: ReturnType<typeof halfSent>[] = [];
  try {
    const one = await product('Product one');
    await one.as().saveAccount('customer-1', 'First customer');
    const document = await one.as('customer-1').uploadPdf(t.f.bytes, 'a.pdf');
    const plain = await t.service.keys.createKey({ accountId: t.account.accountId, label: 'Plain', scopes: ['webhooks:manage'], expiresAt: null });
    const hook = JSON.stringify({ url: 'https://example.com/planted', events: ['request.completed'] });
    const count = async () => (await admin.query(`SELECT (SELECT count(*) FROM esign.endpoints)::int AS hooks,(SELECT count(*) FROM esign.documents)::int AS documents,
      (SELECT count(*) FROM esign.requests)::int AS requests,(SELECT count(*) FROM esign.office_sessions)::int AS sessions,(SELECT count(*) FROM esign.accounts)::int AS accounts`)).rows[0];
    const before = await count();
    calls.push(
      halfSent(t.base, 'POST', '/v1/webhook-endpoints', one.apiKey, 'customer-1', hook),
      halfSent(t.base, 'POST', '/v1/webhook-endpoints', plain.plaintext, undefined, hook),
      halfSent(t.base, 'POST', '/v1/documents', one.apiKey, 'customer-1', t.f.bytes),
      halfSent(t.base, 'POST', '/v1/office-sessions', one.apiKey, 'customer-1', JSON.stringify({ person: people.ann })),
      halfSent(t.base, 'PUT', '/v1/accounts/customer-2', one.apiKey, undefined, JSON.stringify({ name: 'Too late' })),
      halfSent(t.base, 'POST', '/v1/signature-requests', one.apiKey, 'customer-1', JSON.stringify({ documentId: document.id, title: 'Late', senderName: 'Late',
        signers: [{ key: 'one', name: 'Signer', email: 'late@example.com', order: 1 }], senderConfirmation: { version: SENDER_CONFIRMATION.version, accepted: true, confirmedBy: 'Late' } })),
    );
    await counted(admin, 8);
    expect(await t.service.keys.revokeKey(one.accountId, one.apiKeyId)).toBe(true);
    expect(await t.service.keys.revokeKey(t.account.accountId, plain.apiKeyId)).toBe(true);
    expect(await Promise.all(calls.map(each => each.finish()))).toEqual([401, 401, 401, 401, 401, 401]);
    expect(await count()).toEqual(before);
    expect(t.f.mail).toEqual([]);
  } finally { for (const each of calls) each.close(); await close(); }
}, 60_000);

test.skipIf(!databaseUrl)('the slow uploads of one product leave places for another', async () => {
  const { t, admin, product, close } = await products();
  const calls: ReturnType<typeof halfSent>[] = [];
  try {
    const one = await product('Product one'), two = await product('Product two');
    for (const customer of ['a', 'b', 'c']) await one.as().saveAccount(customer, customer);
    await two.as().saveAccount('a', 'a');
    for (const customer of ['a', 'a', 'b', 'b', 'c']) calls.push(halfSent(t.base, 'POST', '/v1/documents', one.apiKey, customer, t.f.bytes));
    await counted(admin, 9);
    await expect(one.as('c').uploadPdf(t.f.bytes, 'full.pdf')).rejects.toMatchObject({ status: 503 });
    expect((await two.as('a').uploadPdf(t.f.bytes, 'other.pdf')).id).toMatch(/^doc_/);
    expect(await Promise.all(calls.map(each => each.finish()))).toEqual([201, 201, 201, 201, 201]);
    expect((await one.as('c').uploadPdf(t.f.bytes, 'after.pdf')).id).toMatch(/^doc_/);
  } finally { for (const each of calls) each.close(); await close(); }
}, 60_000);

test.skipIf(!databaseUrl)('a person without an email address signs off a document, and the certificate keeps the name the customer had when it was sent', async () => {
  const { t, product, close } = await products();
  try {
    const one = await product('Product one');
    const account = await one.as().saveAccount('customer-1', 'Old Name Ltd') as CustomerAccount;
    const ann = await (await one.open('customer-1', { id: 'user:42', name: 'Ann Sender', email: null })).user();
    expect(await ann.ok('openOffice')).toMatchObject({ accountName: 'Old Name Ltd', person: { id: 'user:42', name: 'Ann Sender' } });
    expect(await (await (await one.open('customer-1', { id: 'user:43', name: 'No address' })).user()).ok('openOffice')).toMatchObject({ person: { id: 'user:43' } });
    const draft = await ann.draft();
    await ann.ok('sendOfficeRequest', { requestId: draft.id }, ann.seen(draft));
    expect(await one.as().saveAccount('customer-1', 'New Name Ltd')).toEqual({ ...account, name: 'New Name Ltd' });
    expect((await ann.ok('openOffice')).accountName).toBe('New Name Ltd');
    await signFromLink(await until(() => t.f.mailbox('signer@example.com')));
    await finished(ann, draft.id);
    const certificate = await words(await file(ann, draft.id, 'certificate'));
    expect(certificate).toContain('Account recorded by the service “Old Name Ltd”');
    expect(certificate).toContain('Person named by the connected software: “Ann Sender” (“user:42”)');
    expect(certificate).toContain(`Account ${account.id}`);
    expect(certificate).not.toContain('undefined');
    const evidence = await ann.ok('listOfficeEvidence', { requestId: draft.id }) as { type: string; person?: unknown; apiKeyId: string }[];
    expect(evidence.find(event => event.type === 'sent')).toMatchObject({ person: { id: 'user:42', name: 'Ann Sender' }, apiKeyId: one.apiKeyId });
  } finally { await close(); }
}, 60_000);
