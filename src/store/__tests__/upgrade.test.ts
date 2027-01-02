import { createHmac, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import pg from 'pg';
import { expect, test } from 'vitest';
import { MEMBER_TABLES } from '../members.js';
import { createPostgresBlobStore, createPostgresStore, migrate, SCHEMA_VERSION } from '../index.js';
import { databaseUrl } from './database.js';
import { freePort, until } from '../../__tests__/integration-fixture.js';
import { startService } from '../../index.js';
import { readConfig } from '../../config/index.js';
import { createLogger } from '../../config/logger.js';
import { pageUrl, SENDER_CONFIRMATION, SENDER_CONFIRMATION_MANY, type AccountLook, type Batch, type CustomerAccount, type EmailMessage, type MemberService, type SignatureRequest, type Template } from '../../contract/index.js';
import { drawPng } from '../../pdf/png-fixtures.js';
import { createClient, sha256, signFromLink } from '../../../examples/outside-client/client.mjs';

// Written by the published service itself, not by hand: one finished request, one half signed and one draft.
// The one from version 4 also has an office user in the middle of their work, the one from version 5 a product with a customer,
// the one from version 7 a template, the one from version 8 a logo and a request with reminders, the one from version 9 people who sign in here, and the one from version 10
// a template that went to two people and another table of twenty that was stopped.
interface Saved {
  keys: Record<string, string>; accountId: string; apiKey: string; completed: SignatureRequest; open: SignatureRequest; draft: SignatureRequest;
  officeToken?: string; officeCode?: string; officeDraft?: SignatureRequest;
  productKey?: string; customer?: CustomerAccount; customerDraft?: SignatureRequest; template?: Template; savedLook?: AccountLook; reminded?: SignatureRequest;
  people?: Awaited<ReturnType<MemberService['list']>>; memberToken?: string; memberDraft?: SignatureRequest;
  batchKey?: string; finishedBatch?: Batch; stoppedBatch?: Batch;
}
const logo = drawPng(30, 10, x => [x, 30, 90, 255]);
const read = (name: string) => readFileSync(new URL('./upgrade/' + name, import.meta.url));

test.skipIf(!databaseUrl).each([3, 4, 5, 7, 8, 9, 10])('a version %i database with real documents is upgraded in place, and everything in it still works', async from => {
  const saved = JSON.parse(read(`version-${from}.json`).toString('utf8')) as Saved;
  const dump = gunzipSync(read(`version-${from}.sql.gz`)).toString('utf8');
  const suffix = randomBytes(8).toString('hex'), name = 'upgrade_' + suffix, role = 'service_' + suffix, password = randomBytes(24).toString('hex');
  const admin = new pg.Client({ connectionString: databaseUrl });
  await admin.connect();
  await admin.query(`CREATE ROLE ${role} LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD '${password}'`);
  await admin.query(`CREATE DATABASE ${name}`);
  const url = new URL(databaseUrl!);
  url.pathname = '/' + name;
  const loader = new pg.Client({ connectionString: url.toString() });
  await loader.connect();
  let service: Awaited<ReturnType<typeof startService>> | undefined;
  try {
    await loader.query(dump.split('\n').filter(line => !line.startsWith('\\')).join('\n'));
    await loader.end();
    const migration = new pg.Client({ connectionString: url.toString(), options: '-c search_path=pg_catalog' });
    await migration.connect();
    const tables = ['accounts', 'keys', 'documents', 'requests', 'endpoints', 'evidence', 'jobs', 'idempotency', 'blobs', 'email_allowances', 'deletions', ...(from === 3 ? [] : ['office_sessions']), ...(from >= 5 ? ['customers'] : []), ...(from >= 7 ? ['templates', 'template_versions'] : []), ...(from >= 8 ? ['looks'] : []), ...(from >= 9 ? MEMBER_TABLES : []), ...(from >= 10 ? ['batches', 'batch_rows'] : [])];
    const contents = async () => {
      const result: Record<string, { sum: string; rows: number }> = {};
      for (const table of tables)
        result[table] = (await migration.query(`SELECT coalesce(md5(string_agg(t::text,'|' ORDER BY t::text)),'') AS sum, count(*)::int AS rows FROM esign.${table} t`)).rows[0];
      return result;
    };
    const before = await contents();
    expect((await migration.query('SELECT version FROM esign.schema_version')).rows[0].version).toBe(from);
    expect(before.requests?.rows).toBe(from >= 10 ? 7 + saved.finishedBatch!.counts.sent + saved.stoppedBatch!.counts.sent : from === 9 ? 7 : from === 8 ? 6 : Math.min(from, 5));
    url.username = role; url.password = password;
    await expect(createPostgresStore(url.toString())).rejects.toThrow();
    const cursorKey = (await migration.query('SELECT cursor_key FROM esign.schema_version')).rows[0].cursor_key;
    await migrate(migration, role);
    // A second run, as after an interrupted deployment, changes nothing either.
    await migrate(migration, role);
    expect(await contents()).toEqual(before);
    expect((await migration.query('SELECT version,cursor_key FROM esign.schema_version')).rows[0]).toEqual({ version: SCHEMA_VERSION, cursor_key: cursorKey });
    await migration.end();
    await (await createPostgresBlobStore(url.toString())).close();

    const port = await freePort(), mail: EmailMessage[] = [];
    const config = readConfig({ ...saved.keys, ...(from >= 9 ? { SIGN_IN: 'email' } : {}), DATABASE_URL: url.toString(), BASE_URL: `http://localhost:${port}`, PORT: String(port), SMTP_HOST: 'localhost', SMTP_FROM: 'sender@example.com' });
    // Keep the request from 2 January 2027 open however long after that day the test runs.
    const clockShift = new pg.Client({ connectionString: new URL('/' + name, databaseUrl).toString() });
    await clockShift.connect();
    await clockShift.query("UPDATE esign.requests SET data=jsonb_set(data,'{request,expiresAt}',to_jsonb($2::text)) WHERE id=$1", [saved.open.id, new Date(Date.now() + 86_400_000).toISOString()]);
    const now = new Date().toISOString();
    if (from >= 4) await clockShift.query(`UPDATE esign.office_sessions SET data=data||jsonb_build_object('createdAt',$1::text,'codeExpiresAt',$2::text)||
      CASE WHEN data->>'tokenHash' IS NULL THEN '{}' ELSE jsonb_build_object('startedAt',$1::text,'lastUsedAt',$1::text) END`, [now, new Date(Date.now() + 60_000).toISOString()]);
    if (from >= 9) await clockShift.query("UPDATE esign.sign_ins SET data=data||jsonb_build_object('createdAt',$1::text,'lastUsedAt',$1::text)", [now]);
    await clockShift.end();
    service = await startService(config, { logger: createLogger(() => {}), mailer: { async send(message) { mail.push(message); } } });
    const client = createClient({ baseUrl: config.baseUrl, apiKey: saved.apiKey });
    /** The invitation went out before the upgrade. Somebody asks for reminders now, and the server is off or holds its work back until long after the first one. */
    const remindAfterUpgrade = async () => {
      await client.changeReminders(saved.open.id, 1);
      await service!.close();
      const shift = new pg.Client({ connectionString: new URL('/' + name, databaseUrl).toString() });
      await shift.connect();
      // Only the date is set. That it becomes an email is the work of the service alone.
      const late = new Date(Date.now() - 3_600_000).toISOString();
      await shift.query(`UPDATE esign.requests SET data=jsonb_set(jsonb_set(data,'{remindAt}',to_jsonb($2::text)),'{signerSecrets,1,reminder,nextAt}',to_jsonb($2::text))||'{"remindEveryDays":1}'
        || jsonb_build_object('request',data->'request'||jsonb_build_object('expiresAt',$3::text)) WHERE id=$1`, [saved.open.id, late, new Date(Date.now() + 10 * 86_400_000).toISOString()]);
      await shift.end();
      const options = { logger: createLogger(() => {}), mailer: { async send(message: EmailMessage) { mail.push(message); } } };
      const reminded = () => mail.filter(message => message.subject.startsWith('Reminder: '));
      service = await startService(config, { ...options, runWorker: false });
      await new Promise(resolve => setTimeout(resolve, 1500));
      expect([reminded(), (await client.getRequest(saved.open.id)).reminders]).toEqual([[], { everyDays: 1, sent: 0, nextAt: late }]);
      await service.close();
      service = await startService(config, options);
      const after = await until(async () => { const { reminders } = await client.getRequest(saved.open.id); return reminders?.sent ? reminders : undefined; });
      expect(after.sent).toBe(1);
      expect(Date.parse(after.nextAt!)).toBeGreaterThan(Date.now() + 80_000_000);
      expect(reminded().map(message => message.to.email)).toEqual(['cora@example.com']);
      expect([Buffer.from(reminded()[0]!.logo!).subarray(1, 4).toString(), reminded()[0]!.html.includes('background:#174a80')]).toEqual(['PNG', true]);
    };
    expect(await client.getRequest(saved.completed.id)).toEqual(saved.completed);
    for (const file of ['original', 'presented', 'sealed', 'certificate', 'proof'] as const) {
      const response = await fetch(`${config.baseUrl}/v1/signature-requests/${saved.completed.id}/files/${file}`, { headers: { authorization: 'Bearer ' + saved.apiKey } });
      expect(sha256(new Uint8Array(await response.arrayBuffer()))).toBe(saved.completed.hashes[file]);
    }
    // Exactly what it was, with nothing added to it.
    expect(JSON.parse(JSON.stringify(await client.getRequest(saved.draft.id)))).toStrictEqual(saved.draft);
    if (from >= 8) {
      expect(JSON.parse(JSON.stringify(await client.getRequest(saved.reminded!.id)))).toStrictEqual(saved.reminded);
      const painter = createClient({ baseUrl: config.baseUrl, apiKey: (await service.keys.createKey({ accountId: saved.accountId, label: 'Look', scopes: ['look:manage'], expiresAt: null })).plaintext });
      expect(await painter.getLook()).toEqual(saved.savedLook);
    }
    if (from === 7) {
      // Letter for letter, and in the same order.
      for (const [id, before] of [[saved.completed.id, saved.completed], [saved.draft.id, saved.draft], [saved.open.id, { ...saved.open, expiresAt: (await client.getRequest(saved.open.id)).expiresAt }]] as const) {
        const response = await fetch(`${config.baseUrl}/v1/signature-requests/${id}`, { headers: { authorization: 'Bearer ' + saved.apiKey } });
        expect(await response.text()).toBe(JSON.stringify(before));
      }
      // The logo is the other new part. A key from before cannot change it.
      await expect(client.saveLogo(logo)).rejects.toMatchObject({ status: 403, code: 'insufficient_scope' });
      const painter = createClient({ baseUrl: config.baseUrl, apiKey: (await service.keys.createKey({ accountId: saved.accountId, label: 'Look', scopes: ['look:manage'], expiresAt: null })).plaintext });
      await painter.saveLogo(logo); await painter.saveLook('#174a80');
      expect(JSON.parse(JSON.stringify(await client.getRequest(saved.open.id)))).toStrictEqual({ ...saved.open, expiresAt: expect.any(String) });
      await remindAfterUpgrade();
    }
    // The second person signs with the link they got before the upgrade.
    const second = saved.open.signers[1]!;
    const token = createHmac('sha256', config.linkKey).update(`${saved.open.id}.${second.id}.1`).digest('base64url');
    await signFromLink(pageUrl(config.baseUrl, 'sign', saved.open.id, token));
    const done = await until(async () => { const r = await client.getRequest(saved.open.id); return r.status === 'completed' ? r : undefined; });
    expect(done.hashes.sealed).toMatch(/^[0-9a-f]{64}$/);
    await client.sendRequest(saved.draft.id);
    await until(() => mail.find(message => message.to.email === 'dan@example.com'));
    if (from === 3) return;
    if (from >= 9) {
      expect(await service.members.list(saved.accountId)).toEqual(saved.people);
      const response = await fetch(`${config.baseUrl}/office/requests/${saved.memberDraft!.id}`, { headers: { authorization: 'Bearer ' + saved.memberToken } });
      expect(await response.json()).toStrictEqual(saved.memberDraft);
    }
    if (from >= 10) {
      // A table that was stopped goes on where it stopped, and no one gets a second document.
      const sender = createClient({ baseUrl: config.baseUrl, apiKey: saved.batchKey! });
      expect(JSON.parse(JSON.stringify([await sender.getBatch(saved.finishedBatch!.id), await sender.getBatch(saved.stoppedBatch!.id)]))).toStrictEqual([saved.finishedBatch, saved.stoppedBatch]);
      await sender.continueBatch(saved.stoppedBatch!.id, { version: SENDER_CONFIRMATION_MANY.version, accepted: true, confirmedBy: 'Sender' });
      expect((await until(async () => { const batch = await sender.getBatch(saved.stoppedBatch!.id); return batch.status === 'finished' ? batch : undefined; })).counts.sent).toBe(20);
      const others = mail.map(message => message.to.email).filter(address => address.startsWith('waits'));
      expect(new Set(others).size).toBe(others.length);
    }

    // The office user goes on in the page that was open, and a link that was not opened yet still works once.
    const office = async (method: string, path: string, token: string, body?: unknown) => {
      const response = await fetch(config.baseUrl + path, { method, headers: { ...(token ? { authorization: 'Bearer ' + token } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}) });
      return { status: response.status, body: await response.json() as any };
    };
    const mine = await office('GET', '/office/requests/' + saved.officeDraft!.id, saved.officeToken!);
    expect(mine).toMatchObject({ status: 200, body: { id: saved.officeDraft!.id, status: 'draft', mine: true } });
    const sent = await office('POST', `/office/requests/${saved.officeDraft!.id}/send`, saved.officeToken!, { documentSha256: mine.body.hashes.presented,
      placementRevision: mine.body.placementRevision, confirmation: { version: SENDER_CONFIRMATION.version, accepted: true } });
    expect(sent).toMatchObject({ status: 200, body: { status: 'in_progress' } });
    const invited = await until(() => mail.find(message => message.to.email === 'fay@example.com'));
    await signFromLink(/http:\/\/localhost:\d+\/sign\/\S+/.exec(invited.text)![0]);
    await until(async () => (await client.getRequest(saved.officeDraft!.id)).status === 'completed' || undefined);
    expect((await office('POST', '/office/session', '', { code: saved.officeCode })).status).toBe(201);
    expect((await office('POST', '/office/session', '', { code: saved.officeCode })).status).toBe(401);

    // A key from before cannot do anything with templates until a new one is made for it.
    await expect(client.listTemplates()).rejects.toMatchObject({ status: 403, code: 'insufficient_scope' });
    const key = (await service.keys.createKey({ accountId: saved.accountId, label: 'New', scopes: ['templates:read', 'templates:write', 'requests:write'], expiresAt: null })).plaintext;
    const renewed = createClient({ baseUrl: config.baseUrl, apiKey: key });
    const template = await renewed.createTemplate({ name: 'From an old document', documentId: saved.draft.documentId, title: 'Old document', roles: [{ key: 'one', label: 'Signer', order: 1 }] });
    const made = await renewed.createRequestFromTemplate({ template: { id: template.id }, people: [{ role: 'one', name: 'Hal', email: 'hal@example.com' }], senderName: 'Sender',
      send: false, senderConfirmation: { version: SENDER_CONFIRMATION.version, accepted: true, confirmedBy: 'Sender' } });
    expect([made.template, made.documentId]).toEqual([{ id: template.id, version: 1 }, saved.draft.documentId]);
    if (from === 4) return;
    if (saved.template) {
      const reader = createClient({ baseUrl: config.baseUrl, apiKey: (await service.keys.createKey({ accountId: saved.accountId, label: 'Reader', scopes: ['templates:read'], expiresAt: null })).plaintext });
      expect(JSON.parse(JSON.stringify(await reader.getTemplate(saved.template.id)))).toStrictEqual(saved.template);
    }

    // The customer of the product is still the same account under the same name.
    const its = createClient({ baseUrl: config.baseUrl, apiKey: saved.productKey!, account: saved.customer!.reference });
    expect(await its.saveAccount(saved.customer!.reference, saved.customer!.name).catch(error => error.code)).toBe('invalid_request');
    expect(await createClient({ baseUrl: config.baseUrl, apiKey: saved.productKey! }).saveAccount(saved.customer!.reference, saved.customer!.name)).toEqual(saved.customer);
    expect(await its.getRequest(saved.customerDraft!.id)).toEqual(saved.customerDraft);
    await its.sendRequest(saved.customerDraft!.id);
    await until(() => mail.find(message => message.to.email === 'gus@example.com'));
    const product = createClient({ baseUrl: config.baseUrl, apiKey: saved.productKey! });
    expect(await product.closeAccount(saved.customer!.reference, 'cancel')).toMatchObject({ id: saved.customer!.id, status: 'closed' });
    await until(async () => (await its.getRequest(saved.customerDraft!.id)).status === 'voided' || undefined);
  } finally {
    await service?.close();
    await admin.query(`DROP DATABASE ${name} WITH (FORCE)`);
    await admin.query(`DROP ROLE ${role}`);
    await admin.end();
  }
}, 60_000);
