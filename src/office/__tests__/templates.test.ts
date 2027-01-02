import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { PDFDocument } from 'pdf-lib';
import { expect, test } from 'vitest';
import { databaseUrl } from '../../store/__tests__/database.js';
import { until } from '../../__tests__/integration-fixture.js';
import { deleteRecord } from '../../store/index.js';
import { LIMITS, OFFICE_ROUTES, SENDER_CONFIRMATION, type OfficeRequest, type OfficeRouteName, type SignatureRequest, type Template } from '../../contract/index.js';
import { createClient, signFromLink } from '../../../examples/outside-client/client.mjs';
import { nonexistent } from '../../http/__tests__/access-fixture.js';
import { file, finished, officeFixture, people, refused, words } from './fixture.js';

const senderConfirmation = { version: SENDER_CONFIRMATION.version, accepted: true as const, confirmedBy: 'Software user' };
const box = (signer: string, x: number, y = 40) => ({ signer, type: 'signature' as const, page: 1, x, y, width: 120, height: 40 });
const roles = [{ key: 'landlord', label: 'Landlord', order: 1 }, { key: 'tenant', label: 'Tenant', order: 2 }];
const placement = { mode: 'fields' as const, fields: [box('landlord', 20), box('tenant', 200)] };
const ada = { name: 'Ada Landlord', email: 'ada@example.com' }, ben = { name: 'Ben Tenant', email: 'ben@example.com' };
const pair = [{ role: 'landlord', ...ada }, { role: 'tenant', ...ben }];
const cat = { key: 'guest', name: 'Cat Guest', email: 'cat@example.com', order: 3 };
const places = (r: SignatureRequest) => r.placement.mode === 'fields' ? r.placement.fields.map(field => [r.signers.find(each => each.id === field.signerId)!.key, field.x]) : r.placement.mode;

/** One account with a manager, two senders and software, and a template that the manager made from a PDF of their own. */
async function templates() {
  const t = await officeFixture();
  const admin = new pg.Client({ connectionString: t.f.db.adminUrl });
  await admin.connect();
  const boss = await t.open({ id: 'boss', name: 'Boss', email: 'boss@example.com' }, { role: 'manager' });
  const ann = await t.open(people.ann, { metadata: { project: '17' } }), bob = await t.open(people.bob);
  const document = await boss.ok('uploadOfficeDocument', { query: '?filename=lease.pdf' }, t.f.bytes) as { id: string; presentedSha256: string };
  const content = { name: 'Lease', documentId: document.id, title: 'Lease agreement', message: 'Please sign.', expiresInDays: 30, roles, placement };
  const template = await boss.ok('createOfficeTemplate', {}, content) as Template;
  const use = (extra: Record<string, unknown> = {}) => ({ template: { id: template.id, version: 1 }, people: pair, senderName: 'Example Ltd', title: 'Lease agreement', message: 'Please sign.', expiresInDays: 30, ...extra });
  const requests = async () => (await admin.query('SELECT count(*)::int AS n FROM esign.requests')).rows[0].n as number;
  return { t, admin, boss, ann, bob, document, content, template, use, requests, async close() { await admin.end(); await t.close(); } };
}

test.skipIf(!databaseUrl)('a sender uses a template of a manager, and the finished certificate says which version it was', async () => {
  const { t, admin, boss, ann, document, content, template, use, close } = await templates();
  try {
    expect(template).toEqual({ id: expect.stringMatching(/^tpl_/), reference: null, version: 1, archived: false, createdAt: expect.any(String), savedAt: expect.any(String), ...content });
    expect(await ann.ok('getOfficeTemplate', { templateId: template.id })).toEqual({ ...template, filename: 'lease.pdf', pages: [expect.any(Object)], documentSha256: document.presentedSha256 });
    const blobs = async () => (await admin.query('SELECT count(*)::int AS n FROM esign.blobs')).rows[0].n;
    const before = await blobs();
    const draft = await ann.ok('createOfficeDraftFromTemplate', {}, use({ title: 'Lease for 4 Main Street' }), 'same') as OfficeRequest;
    expect(draft).toMatchObject({ status: 'draft', mine: true, documentId: document.id, title: 'Lease for 4 Main Street', message: 'Please sign.', metadata: { project: '17' },
      template: { id: template.id, version: 1 }, signers: [{ key: 'landlord', order: 1, ...ada }, { key: 'tenant', order: 2, ...ben }] });
    expect(places(draft)).toEqual([['landlord', 20], ['tenant', 200]]);
    expect(Math.round((Date.parse(draft.expiresAt!) - Date.parse(draft.createdAt)) / 86_400_000)).toBe(30);
    // No copy of the PDF was made, and repeating the call makes nothing new.
    expect(await blobs()).toBe(before);
    expect((await ann.ok('createOfficeDraftFromTemplate', {}, use({ title: 'Lease for 4 Main Street' }), 'same')).id).toBe(draft.id);

    // A later version changes nothing for what was made before.
    const longer = await boss.ok('saveOfficeTemplate', { templateId: template.id }, { ...content, baseVersion: 1, name: 'Lease 2028', message: undefined, placement: { mode: 'signature_page' } }) as Template;
    expect(longer).toMatchObject({ version: 2, name: 'Lease 2028', message: null, createdAt: template.createdAt });
    await refused(ann.call('sendOfficeRequest', { requestId: draft.id }, { ...ann.seen(draft), confirmation: { ...ann.seen(draft).confirmation, accepted: false } }), 400, 'invalid_request');
    await ann.ok('sendOfficeRequest', { requestId: draft.id }, ann.seen(draft));
    for (const { email } of pair) await signFromLink(await until(() => t.f.mailbox(email)));
    const done = await finished(ann, draft.id);
    expect(places(done)).toEqual([['landlord', 20], ['tenant', 200]]);
    const evidence = await ann.ok('listOfficeEvidence', { requestId: draft.id }) as { type: string; template?: unknown; statement: { agreedBy: string } | null }[];
    expect(evidence.filter(event => 'template' in event).map(event => [event.type, event.template, event.statement])).toEqual([['created', { id: template.id, version: 1 }, null]]);
    expect(evidence.find(event => event.type === 'sent')!.statement!.agreedBy).toBe('Ann Sender');
    expect(await words(await file(ann, draft.id, 'certificate'))).toContain(`Made from template: ${template.id}, version 1`);

    // A version that somebody still has open can be used, and everything else is the newest.
    expect(places(await ann.ok('createOfficeDraftFromTemplate', {}, use()))).toEqual([['landlord', 20], ['tenant', 200]]);
    expect(places(await ann.ok('createOfficeDraftFromTemplate', {}, use({ template: { id: template.id, version: 2 }, message: '' })))).toBe('signature_page');
    expect((await ann.ok('getOfficeTemplate', { templateId: template.id })).version).toBe(2);
    // Anything that was not made from a template stays as it always was.
    const plain = await ann.draft();
    expect(plain).not.toHaveProperty('template');
    expect((await ann.ok('listOfficeEvidence', { requestId: plain.id }))[0]).not.toHaveProperty('template');
  } finally { await close(); }
}, 60_000);

test.skipIf(!databaseUrl)('every role needs one person, and more people are only possible without the boxes', async () => {
  const { t, ann, document, content, template, use, requests, close } = await templates();
  try {
    const wrong = async (body: unknown, path: string, code: 'invalid_request' | 'not_found' = 'invalid_request') => {
      const response = await ann.call('createOfficeDraftFromTemplate', {}, body);
      const { error } = await response.json() as { error: { code: string; issues?: { path: string; message: string }[] } };
      expect([response.status, error.code]).toEqual([code === 'not_found' ? 404 : 400, code]);
      if (path) expect(error.issues!.map(issue => issue.path)).toContain(path);
      return error.issues?.map(issue => issue.message).join(' ');
    };
    expect(await wrong(use({ people: [pair[0]] }), 'people')).toContain('Tenant');
    await wrong(use({ people: [...pair, { role: 'guest', ...cat, key: undefined, order: undefined }] }), 'people.2.role');
    await wrong(use({ people: [pair[0], pair[0]] }), 'people.1.role');
    await wrong(use({ extraPeople: [cat] }), 'signaturePage');
    await wrong(use({ extraPeople: [{ ...cat, key: 'tenant' }], people: [pair[0]] , signaturePage: true }), 'extraPeople.0.key');
    await wrong(use({ template: { id: template.id, version: 2 } }), '', 'not_found');
    await wrong(use({ template: { id: nonexistent(template.id), version: 1 } }), '', 'not_found');
    expect(await requests()).toBe(0);
    const more = await ann.ok('createOfficeDraftFromTemplate', {}, use({ extraPeople: [cat], signaturePage: true })) as OfficeRequest;
    expect([places(more), more.signers.map(signer => [signer.key, signer.order])]).toEqual(['signature_page', [['landlord', 1], ['tenant', 2], ['guest', 3]]]);
    expect(places(await ann.ok('createOfficeDraftFromTemplate', {}, use({ signaturePage: true })))).toBe('signature_page');

    // The same for software, and a template without boxes takes more people as they are.
    const { client } = t.account;
    const api = await client.createTemplate({ ...content, reference: 'lease', placement: { mode: 'fields', fields: [...placement.fields, { ...box('tenant', 200, 90), type: 'name', width: 60, height: 12 }] } });
    const ask = (extra: Record<string, unknown> = {}) => ({ template: { reference: 'lease' }, people: pair, senderName: 'Example Ltd', senderConfirmation, ...extra });
    await expect(client.createRequestFromTemplate(ask({ extraPeople: [cat] }))).rejects.toMatchObject({ code: 'invalid_request' });
    const long = { ...pair[1]!, name: 'Maximiliana Alexandrina von Hohenstein-Langenburg zu Waldeck' };
    await expect(client.createRequestFromTemplate(ask({ people: [pair[0], long] }))).rejects.toMatchObject({ code: 'invalid_request', issues: [{ path: 'fields.2', message: expect.stringContaining(long.name) }] });
    expect(places(await client.createRequestFromTemplate(ask({ people: [pair[0], long], signaturePage: true, send: false })))).toBe('signature_page');
    await client.saveTemplate(api.id, { ...content, baseVersion: 1, placement: { mode: 'signature_page' } });
    expect((await client.createRequestFromTemplate(ask({ extraPeople: [cat], send: false }))).signers).toHaveLength(3);
    // What is left out comes from the template, and the confirmation is asked for every time.
    const sent = await client.createRequestFromTemplate(ask({ template: { id: api.id, version: 1 } }), 'retry');
    expect(sent).toMatchObject({ status: 'in_progress', documentId: document.id, title: 'Lease agreement', message: 'Please sign.', template: { id: api.id, version: 1 } });
    expect((await client.createRequestFromTemplate(ask({ template: { id: api.id, version: 1 } }), 'retry')).id).toBe(sent.id);
    await expect(client.createRequestFromTemplate(ask(), 'retry')).rejects.toMatchObject({ code: 'idempotency_conflict' });
    expect((await client.evidence(sent.id))[0]).toMatchObject({ type: 'created', template: { id: api.id, version: 1 }, statement: { agreedBy: 'Software user' } });
    expect(await client.createRequestFromTemplate(ask({ send: false, title: 'Other', message: '', expiresInDays: 3 }))).toMatchObject({ title: 'Other', message: null, status: 'draft' });
    await expect(client.createRequestFromTemplate({ ...ask(), senderConfirmation: undefined } as any)).rejects.toMatchObject({ code: 'invalid_request' });
  } finally { await close(); }
}, 60_000);

/** Every office route that is about a template or a document of somebody else. True when a sender may use it. */
const senderMay = {
  listOfficeTemplates: true, getOfficeTemplate: true, createOfficeTemplate: false, saveOfficeTemplate: false,
  archiveOfficeTemplate: false, restoreOfficeTemplate: false, readOfficeDocument: false, createOfficeDraftFromTemplate: true,
} satisfies Partial<Record<OfficeRouteName, boolean>>;

test.skipIf(!databaseUrl)('a sender cannot change, put away or look behind a template, and nobody outside the account finds it', async () => {
  const { t, admin, boss, ann, document, content, template, use, requests, close } = await templates();
  try {
    expect(Object.entries(OFFICE_ROUTES).filter(([name, route]) => /template|:documentId/i.test(name + route.path)).map(([name]) => name).sort()).toEqual(Object.keys(senderMay).sort());
    const body = (name: keyof typeof senderMay) => ({ createOfficeTemplate: content, saveOfficeTemplate: { ...content, baseVersion: 1, name: 'Changed' }, createOfficeDraftFromTemplate: use() } as Record<string, unknown>)[name];
    const params = { templateId: template.id, documentId: document.id };
    const all = async () => (await admin.query('SELECT (SELECT jsonb_agg(data) FROM esign.templates) AS a,(SELECT jsonb_agg(data) FROM esign.template_versions) AS b')).rows[0];
    const before = await all();
    for (const [name, allowed] of Object.entries(senderMay) as [keyof typeof senderMay, boolean][])
      if (!allowed) await refused(ann.call(name, params, body(name)), 403, 'insufficient_scope');
    // Not even whether a document exists.
    await refused(ann.call('readOfficeDocument', { documentId: nonexistent(document.id) }), 403, 'insufficient_scope');
    expect(await all()).toEqual(before);
    // The PDF of the template is not theirs, whichever way they ask for it.
    const draft = { documentId: document.id, title: 'Borrowed', senderName: 'Example Ltd', signers: [{ key: 'one', ...ben }] };
    await refused(ann.call('createOfficeDraft', {}, draft), 404, 'not_found');
    const own = await ann.draft();
    await refused(ann.call('createOfficeDraft', {}, { ...draft, replaces: own.id }), 404, 'not_found');
    const made = await ann.ok('createOfficeDraftFromTemplate', {}, use()) as OfficeRequest;
    const secret = await boss.ok('uploadOfficeDocument', {}, t.f.bytes);
    await refused(ann.call('createOfficeDraft', {}, { ...draft, documentId: secret.id, replaces: made.id }), 404, 'not_found');
    expect((await ann.ok('getOfficeRequest', { requestId: made.id })).status).toBe('draft');
    // The colleague cannot take the sender's draft over to get at the PDF either.
    const bob = await t.open(people.bob);
    await refused(bob.call('createOfficeDraft', {}, { ...draft, replaces: made.id }), 404, 'not_found');
    // A manager reads exactly the PDF that was shown to them.
    const shown = await boss.call('readOfficeDocument', { documentId: document.id });
    expect([shown.status, shown.headers.get('content-type')?.split(';')[0]]).toEqual([200, 'application/pdf']);
    expect(Buffer.from(await shown.arrayBuffer()).subarray(0, 5).toString()).toBe('%PDF-');

    // Another company, as a manager and as software, with everything known.
    const other = await t.f.account(t.service);
    const stranger = await t.open(people.ann, { role: 'manager' }, other.apiKey), count = await requests();
    expect(await stranger.ok('listOfficeTemplates')).toEqual([]);
    expect(await other.client.listTemplates()).toEqual([]);
    for (const [name] of Object.entries(senderMay) as [keyof typeof senderMay, boolean][])
      if (name !== 'listOfficeTemplates') await refused(stranger.call(name, params, body(name)), 404, 'not_found');
    for (const attempt of [() => other.client.getTemplate(template.id), () => other.client.saveTemplate(template.id, { ...content, baseVersion: 1 }), () => other.client.archiveTemplate(template.id), () => other.client.restoreTemplate(template.id),
      () => other.client.createTemplate(content), () => other.client.createRequestFromTemplate({ template: { id: template.id }, people: pair, senderName: 'X', senderConfirmation })])
      await expect(attempt()).rejects.toMatchObject({ status: 404, code: 'not_found' });
    expect(await requests()).toBe(count);
    expect((await all()).b).toEqual(before.b);

    // Keys from before have neither scope, and using a template needs no more than making a request.
    const key = async (scopes: any[]) => createClient({ baseUrl: t.base, apiKey: (await t.service.keys.createKey({ accountId: t.account.accountId, label: 'K', scopes, expiresAt: null })).plaintext });
    const old = await key(['documents:write', 'documents:read', 'requests:write', 'requests:read', 'sessions:create_manager', 'webhooks:manage']), reader = await key(['templates:read']);
    for (const attempt of [() => old.listTemplates(), () => old.getTemplate(template.id), () => old.createTemplate(content), () => reader.createTemplate(content), () => reader.archiveTemplate(template.id),
      () => reader.saveTemplate(template.id, { ...content, baseVersion: 1 }), () => reader.createRequestFromTemplate({ template: { id: template.id }, people: pair, senderName: 'X', senderConfirmation })])
      await expect(attempt()).rejects.toMatchObject({ status: 403, code: 'insufficient_scope' });
    expect((await reader.listTemplates()).map(each => each.id)).toEqual([template.id]);
    expect((await old.createRequestFromTemplate({ template: { id: template.id }, people: pair, senderName: 'X', send: false, senderConfirmation })).template).toEqual({ id: template.id, version: 1 });
  } finally { await close(); }
}, 60_000);

test.skipIf(!databaseUrl)('the same reference names a different template for each customer and product', async () => {
  const { t, admin, content, document, close } = await templates();
  try {
    const product = async (name: string) => {
      const account = await t.service.keys.createAccount(name);
      const { plaintext } = await t.service.keys.createKey({ accountId: account.id, label: name, expiresAt: null, scopes: ['accounts:manage', 'documents:write', 'requests:write', 'requests:read', 'templates:read', 'templates:write'] });
      const as = (customer?: string) => createClient({ baseUrl: t.base, apiKey: plaintext, ...(customer ? { account: customer } : {}) });
      return as;
    };
    const one = await product('Product one'), two = await product('Product two'), sides = [[one, 'customer-1'], [one, 'customer-2'], [two, 'customer-1']] as const;
    const made = [];
    for (const [as, customer] of sides) {
      await as().saveAccount(customer, customer);
      const upload = await as(customer).uploadPdf(t.f.bytes, 'lease.pdf');
      await expect(as(customer).createTemplate({ ...content, documentId: document.id })).rejects.toMatchObject({ status: 404 });
      made.push(await as(customer).createTemplate({ ...content, documentId: upload.id, reference: 'lease', title: customer }));
    }
    expect(new Set(made.map(each => each.id)).size).toBe(3);
    for (const [index, [as, customer]] of sides.entries()) {
      const client = as(customer);
      expect((await client.listTemplates()).map(each => each.id)).toEqual([made[index]!.id]);
      expect((await client.createRequestFromTemplate({ template: { reference: 'lease' }, people: pair, senderName: 'X', send: false, senderConfirmation })).documentId).toBe(made[index]!.documentId);
      for (const other of made) if (other !== made[index]) await expect(client.createRequestFromTemplate({ template: { id: other.id }, people: pair, senderName: 'X', send: false, senderConfirmation })).rejects.toMatchObject({ status: 404 });
    }
    // Ten servers set up the same new customer at once: one template, and the others are told so.
    const client = one('customer-1'), again = { ...content, documentId: made[0]!.documentId, reference: 'notice' };
    const answers = await Promise.allSettled(Array.from({ length: 10 }, () => client.createTemplate(again)));
    expect(answers.filter(answer => answer.status === 'fulfilled')).toHaveLength(1);
    for (const answer of answers) if (answer.status === 'rejected') expect(answer.reason).toMatchObject({ status: 409, code: 'template_reference_used' });
    // Without a reference, as many as the limit allows, also at the same moment. What was put away counts too.
    await client.archiveTemplate(made[0]!.id);
    await admin.query(`INSERT INTO esign.templates SELECT account_id,'filler-'||n,data||jsonb_build_object('reference',NULL) FROM esign.templates,generate_series(1,$2::int) n WHERE id=$1`, [made[0]!.id, LIMITS.templates - 4]);
    const last = await Promise.allSettled(Array.from({ length: 6 }, () => client.createTemplate({ ...again, reference: undefined })));
    expect(last.filter(answer => answer.status === 'fulfilled')).toHaveLength(2);
    for (const answer of last) if (answer.status === 'rejected') expect(answer.reason).toMatchObject({ status: 409, code: 'template_limit' });
  } finally { await close(); }
}, 60_000);

test.skipIf(!databaseUrl)('two managers who save at once never overwrite each other, and no version ever changes', async () => {
  const { t, admin, boss, content, template, close } = await templates();
  try {
    const eve = await t.open({ id: 'eve', name: 'Eve', email: 'eve@example.com' }, { role: 'manager' }), templateId = template.id;
    for (let version = 1; version <= 8; version++) {
      const answers = await Promise.all([boss, eve].map((user, who) => user.call('saveOfficeTemplate', { templateId }, { ...content, baseVersion: version, name: `Change ${version} by ${who}` })));
      const loser = answers.findIndex(answer => answer.status !== 201);
      expect(answers.filter(answer => answer.status === 201)).toHaveLength(1);
      await refused(answers[loser]!, 409, 'template_changed');
      expect((await boss.ok('getOfficeTemplate', { templateId }))).toMatchObject({ version: version + 1, name: `Change ${version} by ${1 - loser}` });
    }
    // Saving again after a lost answer gives the same version and not a refusal.
    const change = { ...content, baseVersion: 9, name: 'Lost answer' };
    const first = await boss.ok('saveOfficeTemplate', { templateId }, change, 'once');
    expect(await boss.ok('saveOfficeTemplate', { templateId }, change, 'once')).toEqual(first);
    // The same key for another template is a mistake, and not an answer about the first.
    const second = await boss.ok('createOfficeTemplate', {}, content);
    await refused(boss.call('saveOfficeTemplate', { templateId: second.id }, change, 'once'), 409, 'idempotency_conflict');
    expect(await t.account.client.getTemplate(templateId, 1)).toEqual({ ...template });
    await expect(t.account.client.getTemplate(templateId, 11)).rejects.toMatchObject({ status: 404 });
    await expect(t.account.client.getTemplate(templateId, 1e10)).rejects.toMatchObject({ status: 400 });
    // Who saved each version is kept, and only here.
    const rows = (await admin.query("SELECT version,data->>'personId' AS person FROM esign.template_versions WHERE template_id=$1 ORDER BY version", [templateId])).rows;
    expect([rows.length, rows[0]]).toEqual([10, { version: 1, person: 'boss' }]);
    expect((await admin.query("SELECT 1 FROM esign.template_versions WHERE data::text LIKE '%boss@example.com%'")).rowCount).toBe(0);
    // Boxes that cannot work are refused when the template is saved, and not when somebody needs it.
    const bad = (fields: unknown[]) => boss.call('saveOfficeTemplate', { templateId }, { ...content, baseVersion: 10, placement: { mode: 'fields', fields } });
    await refused(bad([box('landlord', 20), { ...box('tenant', 200), page: 2 }]), 422, 'field_out_of_bounds');
    await refused(bad([box('landlord', 20)]), 400, 'invalid_request');
    expect((await boss.ok('getOfficeTemplate', { templateId })).version).toBe(10);
  } finally { await close(); }
}, 60_000);

test.skipIf(!databaseUrl)('a template that is put away while somebody uses it makes either a whole document or none', async () => {
  const { t, admin, boss, ann, content, template, use, requests, close } = await templates();
  try {
    const templateId = template.id, seen = async () => (await ann.ok('listOfficeTemplates') as Template[]).length;
    expect(await seen()).toBe(1);
    // Somebody is in the middle of making a document: putting away waits for them.
    let done = false, archiving!: Promise<Response>;
    await t.service.store.forAccount(t.account.accountId, async tx => {
      expect((await tx.getTemplate({ id: templateId }, 'use'))!.archived).toBe(false);
      archiving = boss.call('archiveOfficeTemplate', { templateId }).finally(() => { done = true; });
      await new Promise(resolve => setTimeout(resolve, 400));
      expect(done).toBe(false);
    });
    expect((await archiving).status).toBe(200);
    expect(await seen()).toBe(0);
    expect(await boss.ok('listOfficeTemplates')).toMatchObject([{ id: templateId, archived: true, version: 1 }]);
    await refused(ann.call('getOfficeTemplate', { templateId }), 404, 'not_found');
    expect(await boss.ok('getOfficeTemplate', { templateId })).toMatchObject({ archived: true });
    await refused(ann.call('createOfficeDraftFromTemplate', {}, use()), 409, 'template_archived');
    await refused(boss.call('saveOfficeTemplate', { templateId }, { ...content, baseVersion: 1 }), 409, 'template_archived');
    await expect(t.account.client.createRequestFromTemplate({ template: { id: templateId }, people: pair, senderName: 'X', senderConfirmation })).rejects.toMatchObject({ code: 'template_archived' });
    expect(await requests()).toBe(0);
    await boss.ok('archiveOfficeTemplate', { templateId });
    for (let round = 0; round < 6; round++) {
      await admin.query('DELETE FROM esign.rate_limits');
      await boss.ok('restoreOfficeTemplate', { templateId });
      const before = await requests();
      const [away, ...used] = await Promise.all([boss.call('archiveOfficeTemplate', { templateId }), ...Array.from({ length: 4 }, () => ann.call('createOfficeDraftFromTemplate', {}, use()))]);
      expect(away!.status).toBe(200);
      for (const each of used) expect([201, 409]).toContain(each.status);
      expect(await requests()).toBe(before + used.filter(each => each.status === 201).length);
    }
    // Its PDF stays as long as a version names it, also now that it is put away.
    const erase = (id: string) => deleteRecord(admin, t.account.accountId, 'document', id, 'Test', id, new Date().toISOString(), true);
    const blank = await boss.ok('uploadOfficeDocument', {}, t.f.bytes);
    const only = await boss.ok('createOfficeTemplate', {}, { ...content, documentId: blank.id });
    await boss.ok('saveOfficeTemplate', { templateId: only.id }, { ...content, baseVersion: 1 });
    await boss.ok('archiveOfficeTemplate', { templateId: only.id });
    await expect(erase(blank.id)).rejects.toMatchObject({ code: 'invalid_state', issues: [{ path: 'template', message: expect.stringContaining('A template uses this PDF') }] });
    expect((await boss.call('readOfficeDocument', { documentId: blank.id })).status).toBe(200);
    // Deleting a PDF and making a template from it at the same moment: one of them is refused.
    for (let round = 0; round < 6; round++) {
      const document = await boss.ok('uploadOfficeDocument', {}, t.f.bytes);
      const [erased, saved] = await Promise.all([erase(document.id).then(() => true, () => false), boss.call('createOfficeTemplate', {}, { ...content, documentId: document.id })]);
      expect(saved.status).toBe(erased ? 404 : 201);
    }
  } finally { await close(); }
}, 60_000);

test.skipIf(!databaseUrl)('a sender corrects a draft from a template, and its boxes come along', async () => {
  const { t, boss, ann, document, template, use, close } = await templates();
  try {
    const signers = (...list: { key: string; order?: number }[]) => list.map(({ key, order = 1 }) => ({ ...(key === 'landlord' ? ada : key === 'tenant' ? ben : cat), key, order }));
    const correct = async (from: OfficeRequest, list: unknown[], extra = {}) => ann.ok('createOfficeDraft', {}, { documentId: from.documentId, title: 'Corrected', senderName: 'Example Ltd', signers: list, replaces: from.id, ...extra }) as Promise<OfficeRequest>;
    const both = signers({ key: 'landlord' }, { key: 'tenant', order: 2 });
    const first = await ann.ok('createOfficeDraftFromTemplate', {}, use()) as OfficeRequest;
    // Put away in the meantime: what was started can still be finished.
    await boss.ok('archiveOfficeTemplate', { templateId: template.id });
    const second = await correct(first, both);
    const link = { id: template.id, version: 1 };
    expect([places(second), second.template, second.metadata, second.documentId]).toEqual([[['landlord', 20], ['tenant', 200]], link, { project: '17' }, document.id]);
    expect((await ann.ok('listOfficeEvidence', { requestId: second.id }))[0]).toMatchObject({ type: 'created', template: link });
    // Boxes the sender moved are theirs, and are not put back.
    await ann.ok('saveOfficePlacement', { requestId: second.id }, { revision: 0, placement: { mode: 'fields', fields: [box('landlord', 30), box('tenant', 300)] } });
    const moved = await correct(second, both);
    expect(places(moved)).toEqual([['landlord', 30], ['tenant', 300]]);
    // One person more moves everything to a page at the end, and without them the boxes of the template are back.
    const more = await correct(moved, [...both, cat]);
    expect([places(more), more.template]).toEqual(['signature_page', link]);
    const back = await correct(more, both);
    expect([places(back), back.template]).toEqual([[['landlord', 20], ['tenant', 200]], link]);
    // Somebody who chose the page at the end keeps it.
    await ann.ok('saveOfficePlacement', { requestId: back.id }, { revision: 0, placement: { mode: 'signature_page' } });
    const chosen = await correct(back, both);
    expect(places(chosen)).toBe('signature_page');
    // With another PDF it is an ordinary document.
    const upload = await ann.ok('uploadOfficeDocument', {}, t.f.bytes);
    const other = await correct(chosen, both, { documentId: upload.id });
    expect([other.documentId, 'template' in other, places(other)]).toEqual([upload.id, false, 'signature_page']);
    await refused(ann.call('createOfficeDraft', {}, { documentId: document.id, title: 'Back again', senderName: 'X', signers: both, replaces: other.id }), 404, 'not_found');
    await ann.ok('sendOfficeRequest', { requestId: other.id }, ann.seen(other));
  } finally { await close(); }
}, 60_000);

test.skipIf(!databaseUrl)('a draft of a sender becomes a template without anybody’s name or address', async () => {
  const { t, admin, boss, ann, close } = await templates();
  try {
    const marker = randomUUID().slice(0, 8);
    const draft = await ann.draft('Agreement', [{ key: 'person1', name: 'Private ' + marker, email: marker + '@example.com', order: 1 }]);
    const made = await boss.ok('createOfficeTemplate', {}, { name: 'From a draft', documentId: draft.documentId, title: 'Agreement', roles: [{ key: 'person1', label: 'Buyer', order: 1 }] });
    expect(made).toMatchObject({ message: null, expiresInDays: 14, placement: { mode: 'signature_page' } });
    expect((await admin.query('SELECT 1 FROM esign.template_versions WHERE data::text LIKE $1', ['%' + marker + '%'])).rowCount).toBe(0);
    await refused(boss.call('createOfficeTemplate', {}, { ...made, roles: [{ key: 'person1', label: 'Buyer', order: 1, name: 'X' }] }), 400, 'invalid_request');
    // A page size that no reader shows: the box is measured on the real page.
    const small = await PDFDocument.create(); small.addPage([200, 200]);
    const page = await boss.ok('uploadOfficeDocument', {}, await small.save());
    await refused(boss.call('createOfficeTemplate', {}, { name: 'Small', documentId: page.id, title: 'Small', roles: [{ key: 'a', label: 'A', order: 1 }], placement: { mode: 'fields', fields: [box('a', 100)] } }), 422, 'field_out_of_bounds');
    expect(t.f.logs.filter(line => line.includes('unexpected_http_error'))).toEqual([]);
  } finally { await close(); }
}, 60_000);
