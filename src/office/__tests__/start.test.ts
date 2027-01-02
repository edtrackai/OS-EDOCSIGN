import pg from 'pg';
import { PDFDocument } from 'pdf-lib';
import { expect, test } from 'vitest';
import { databaseUrl } from '../../store/__tests__/database.js';
import { until } from '../../__tests__/integration-fixture.js';
import { deleteRecord } from '../../store/index.js';
import { API_ROUTES, type OfficeRequest, type OfficeStarted, type Template } from '../../contract/index.js';
import { createClient, signFromLink } from '../../../examples/outside-client/client.mjs';
import { confirmation, file, finished, officeFixture, people, refused, words, type OfficeUser } from './fixture.js';

// "Send for signing" on a record of the connected software: the screens open with the document filled in.
const values = { address: '4 Main Street', start: '2027-02-01', rent: '1250.5' };
const ben = { role: 'tenant', name: 'Ben Tenant', email: 'ben@example.com' };
const signer = { key: 'one', name: 'Ben Tenant', email: 'ben@example.com', order: 1 };
const box = (y: number) => ({ page: 1, x: 140, y, width: 200, height: 20 });
const blanks = [
  { key: 'address', label: 'Address', kind: 'text', boxes: [box(60)] },
  { key: 'start', label: 'First day', kind: 'date', boxes: [box(100)] },
  { key: 'rent', label: 'Rent', kind: 'money', symbol: '£', boxes: [box(140)] },
  { key: 'extras', label: 'Anything else', kind: 'lines', required: false, boxes: [{ ...box(180), height: 60 }] },
];

async function setup() {
  const t = await officeFixture();
  const admin = new pg.Client({ connectionString: t.f.db.adminUrl });
  await admin.connect();
  const client = createClient({ baseUrl: t.base, apiKey: t.account.apiKey });
  const pdf = await PDFDocument.create();
  pdf.addPage([400, 600]);
  const document = await client.uploadPdf(await pdf.save(), 'lease.pdf');
  const content = { name: 'Lease', documentId: document.id, title: 'Lease agreement', message: 'Please sign.', expiresInDays: 30, roles: [{ key: 'tenant', label: 'Tenant', order: 1 }], blanks,
    placement: { mode: 'fields' as const, fields: [{ signer: 'tenant', type: 'signature' as const, page: 1, x: 20, y: 500, width: 120, height: 40 }] } };
  const template = await client.createTemplate({ ...content, reference: 'lease' } as never) as unknown as Template;
  const ask = (start: unknown, extra: Record<string, unknown> = {}, apiKey = t.account.apiKey) => t.send('POST', API_ROUTES.createOfficeSession.path, apiKey, { person: people.ann, start, ...extra });
  /** Presses the button: a new link each time, as the software does it. */
  async function press(start: unknown = { template: { reference: 'lease' }, people: [ben], values }, extra: Record<string, unknown> = {}): Promise<OfficeUser> {
    const response = await ask(start, extra);
    expect(response.status, await response.clone().text()).toBe(201);
    const { url } = await response.json() as { url: string };
    const opened = await (await t.start(new URLSearchParams(new URL(url).hash.slice(1)).get('c')!)).json() as { token: string; view: { start?: boolean } };
    expect(opened.view.start).toBe(true);
    return t.use(opened.token);
  }
  const wrong = async (start: unknown, extra: Record<string, unknown> = {}) => {
    const response = await ask(start, extra);
    const { error } = await response.json() as { error: { code: string; issues?: { path: string }[] } };
    return [response.status, error.code, error.issues?.map(issue => issue.path)];
  };
  const stored = async () => JSON.stringify((await admin.query("SELECT data FROM esign.office_sessions")).rows);
  const requests = async () => (await admin.query('SELECT count(*)::int AS n FROM esign.requests')).rows[0].n;
  return { t, admin, client, document, content, template, ask, press, wrong, stored, requests, async close() { await admin.end(); await t.close(); } };
}
async function made(user: OfficeUser, key?: string) {
  const answer = await user.ok('openOfficeStart', {}, undefined, key) as Extract<OfficeStarted, { request: unknown }>;
  expect(answer.request, JSON.stringify(answer)).toBeDefined();
  return answer;
}
/** Waits like the page does while another press is being worked on. */
const ready = (user: OfficeUser, key?: string) => until(async () => {
  const response = await user.call('openOfficeStart', {}, undefined, key), body = await response.json() as Extract<OfficeStarted, { request: unknown }> & { error?: { code: string } };
  if (response.status !== 200) expect(['unavailable', 'idempotency_in_progress']).toContain(body.error!.code);
  return response.status === 200 ? body : undefined;
});
async function form(user: OfficeUser) {
  const answer = await user.ok('openOfficeStart', {}) as Extract<OfficeStarted, { form: unknown }>;
  expect(answer.form).toBeDefined();
  return { form: answer.form as Record<string, any>, paths: answer.issues.map(issue => issue.path) };
}
const correct = (old: OfficeRequest, extra: Record<string, unknown> = {}) => ({ documentId: old.documentId, title: old.title, senderName: old.senderName, replaces: old.id,
  signers: old.signers.map(({ key, name, email, order }) => ({ key, name, email, order })), ...extra });

test.skipIf(!databaseUrl)('a template opens ready to send, and the same button finds the same document however it went on', async () => {
  const { t, client, document, press, stored, requests, template, close } = await setup();
  try {
    // Two people of the same company and two presses at once.
    const both = await Promise.all([press(), press()]);
    const answers = await Promise.all(both.map(user => ready(user)));
    expect(answers[0]!.request.id).toBe(answers[1]!.request.id);
    expect(answers.map(answer => answer.again).sort()).toEqual([false, true]);
    expect(await requests()).toBe(1);
    const first = answers[0]!.request;
    expect(first).toMatchObject({ status: 'draft', mine: true, title: 'Lease agreement', message: 'Please sign.', senderName: 'Test account', template: { id: template.id, version: 1, values }, signers: [{ name: 'Ben Tenant' }], placement: { mode: 'fields' } });
    // The one that made it has nothing left, and asking again after a lost answer still finds it.
    const maker = both[answers.findIndex(answer => !answer.again)]!, later = both[answers.findIndex(answer => answer.again)]!;
    expect((await made(maker)).request.id).toBe(first.id);
    await later.ok('endOffice');
    expect(await stored()).not.toContain('Main Street');

    // A colleague with the same record gets a document of their own.
    const bob = await press(undefined, { person: people.bob });
    const his = (await made(bob)).request;
    expect(his.id).not.toBe(first.id);
    await refused(bob.call('getOfficeRequest', { requestId: first.id }), 404, 'not_found');

    // Corrected and sent: the button shows that one, never the cancelled one.
    const second = await maker.ok('createOfficeDraft', {}, correct(first, { title: 'Corrected' })) as OfficeRequest;
    expect((await made(await press())).request.id).toBe(second.id);
    await maker.ok('sendOfficeRequest', { requestId: second.id }, maker.seen(second));
    const again = await press(), sent = await made(again);
    expect([sent.request.id, sent.request.status, sent.again]).toEqual([second.id, 'in_progress', true]);

    // Another one, asked for twice at the same moment.
    const ids = await Promise.all(['one', 'two'].map(async key => (await ready(again, key)).request.id));
    expect(ids[0]).toBe(ids[1]);
    expect(ids[0]).not.toBe(second.id);
    const another = await made(await press());
    expect([another.request.id, another.request.status]).toEqual([ids[0], 'draft']);
    // Deleted and made again.
    await again.ok('voidOfficeRequest', { requestId: ids[0]! }, { reason: 'Not needed', onlyDraft: true });
    const user = await press();
    expect(await made(user)).toMatchObject({ request: { id: ids[0], status: 'voided' }, again: true });
    const { request: fresh } = await made(user, 'make-it-again');
    expect(fresh.status).toBe('draft');
    expect((await made(user, 'make-it-again')).request.id).toBe(fresh.id);
    expect((await made(await press())).request.id).toBe(fresh.id);
    // The same data in another order is the same document.
    await press(undefined, { metadata: { a: '1', b: '2' } }).then(made);
    const turned = await made(await press({ values: Object.fromEntries(Object.entries(values).reverse()), people: [{ email: ben.email, name: ben.name, role: ben.role }], template: { id: template.id } }, { metadata: { b: '2', a: '1' } }));
    expect(turned).toMatchObject({ again: true, request: { metadata: { a: '1', b: '2' }, status: 'draft' } });
    await client.createTemplate({ reference: 'pair', name: 'Pair', documentId: document.id, title: 'Pair', placement: { mode: 'signature_page' }, roles: [{ key: 'b', label: 'B', order: 1 }, { key: 'a', label: 'A', order: 2 }] } as never);
    const pair = [{ role: 'b', name: 'Bo', email: 'bo@example.com' }, { role: 'a', name: 'Al', email: 'al@example.com' }];
    const one = (await made(await press({ template: { reference: 'pair' }, people: pair }))).request, two = (await made(await press({ template: { reference: 'pair' }, people: pair.toReversed() }))).request;
    expect([two.id, two.signers.map(({ name, order }) => [name, order])]).toEqual([one.id, [['Bo', 1], ['Al', 2]]]);
    // Other data is another document.
    expect((await made(await press(undefined, { metadata: { record: '8' } }))).request).toMatchObject({ metadata: { record: '8' }, status: 'draft' });
    expect(t.f.logs.join('\n')).not.toMatch(/Main Street|Ben Tenant/);
  } finally { await close(); }
}, 120_000);

test.skipIf(!databaseUrl)('what is missing opens the form, and completing it uses the start up', async () => {
  const { press, stored, requests, document, template, ask, t, close } = await setup();
  try {
    const user = await press({ template: { id: template.id }, people: [{ role: 'tenant', name: 'Ben\nTenant', email: null }], values: { ...values, address: 'x'.repeat(300), extras: null }, title: 'For Ben' });
    const { form: prepared, paths } = await form(user);
    expect(paths).toEqual(expect.arrayContaining(['people.0.name', 'people.0.email']));
    expect(prepared).toMatchObject({ title: 'For Ben', message: 'Please sign.', expiresInDays: 30, senderName: 'Test account', people: [{ role: 'tenant', name: 'Ben\nTenant', email: '' }], values: { address: 'x'.repeat(300) },
      template: { id: template.id, version: 1, filename: 'lease.pdf' } });
    expect(await requests()).toBe(0);
    const complete = { template: { id: template.id, version: 1 }, people: [ben], senderName: 'Test', title: 'For Ben', message: '', expiresInDays: 30, values, fromStart: true };
    // Nobody else has this start, and it is not good for something else.
    const bob = await press(undefined, { person: people.bob }), plain = await t.open();
    await refused(plain.call('openOfficeStart'), 409, 'invalid_state');
    await refused(plain.call('createOfficeDraftFromTemplate', {}, complete), 409, 'invalid_state');
    await refused(user.call('createOfficeDraft', {}, { documentId: document.id, title: 'x', senderName: 'x', signers: [signer], fromStart: true }), 409, 'invalid_state');
    const draft = await user.ok('createOfficeDraftFromTemplate', {}, complete, 'form') as OfficeRequest;
    expect((await user.ok('createOfficeDraftFromTemplate', {}, complete, 'form')).id).toBe(draft.id);
    await refused(user.call('createOfficeDraftFromTemplate', {}, complete), 409, 'invalid_state');
    expect((await made(user)).request.id).toBe(draft.id);
    await bob.ok('endOffice');
    expect(await stored()).not.toMatch(/xxxx|Main Street/);
    // A text that does not fit is found when the PDF is planned, and so is a missing person.
    expect((await form(await press({ template: { reference: 'lease' }, people: [ben], values: { ...values, address: 'x'.repeat(300) } }))).paths).toEqual(['values.address']);
    expect((await form(await press({ template: { reference: 'lease' }, values }))).paths).toContain('people.0.name');
    expect((await ask({ template: { reference: 'lease' } })).status).toBe(201);
  } finally { await close(); }
}, 120_000);

test.skipIf(!databaseUrl)('a PDF of the software opens once for the person, and only their own correction can use it again', async () => {
  const { t, client, press, wrong, document, requests, close } = await setup();
  try {
    const at = { page: 1, x: 20, y: 500, width: 120, height: 40 };
    const start = { documentId: document.id, title: 'Order 17', signers: [signer], placement: { mode: 'fields', fields: [{ signer: 'one', type: 'signature', ...at }] } };
    const ann = await press(start, { metadata: { order: '17' } }), bob = await t.open(people.bob);
    const draft = (await made(ann)).request;
    expect(draft).toMatchObject({ title: 'Order 17', documentId: document.id, metadata: { order: '17' }, mine: true, placement: { mode: 'fields', fields: [at] } });
    expect(draft).not.toHaveProperty('template');
    const body = { documentId: document.id, title: 'Mine', senderName: 'Test', signers: [signer] };
    for (const user of [ann, bob]) await refused(user.call('createOfficeDraft', {}, body), 404, 'not_found');
    await refused(bob.call('createOfficeDraft', {}, correct(draft)), 404, 'not_found');
    const corrected = await ann.ok('createOfficeDraft', {}, correct(draft, { title: 'Order 17b' })) as OfficeRequest;
    expect(corrected).toMatchObject({ documentId: document.id, metadata: { order: '17' }, placement: { mode: 'fields' } });
    // The permission is for that PDF and no other one of the software.
    const other = await client.uploadPdf(t.f.bytes, 'other.pdf');
    await refused(ann.call('createOfficeDraft', {}, correct(corrected, { documentId: other.id })), 404, 'not_found');
    // Somebody else's draft: a manager can read it and not correct it.
    const boss = await t.open({ id: 'boss', name: 'Boss' }, { role: 'manager' });
    await refused(boss.call('createOfficeDraft', {}, correct(corrected)), 404, 'not_found');

    // Without people, or with a name that does not fit its box, the person completes it.
    const user = await press({ documentId: other.id, title: 'Order 18' });
    const { form: prepared, paths } = await form(user);
    expect(paths).toEqual(['signers.0.name']);
    expect(prepared).toMatchObject({ documentId: other.id, filename: 'other.pdf', title: 'Order 18', signers: [], expiresInDays: 14 });
    await refused(user.call('createOfficeDraft', {}, { ...body, documentId: document.id, fromStart: true }), 409, 'invalid_state');
    await refused(user.call('createOfficeDraft', {}, { ...body, documentId: other.id }), 404, 'not_found');
    const completed = await user.ok('createOfficeDraft', {}, { ...body, documentId: other.id, fromStart: true }) as OfficeRequest;
    expect((await made(await press({ documentId: other.id, title: 'Order 18' }))).request.id).toBe(completed.id);
    await refused(user.call('createOfficeDraft', {}, { ...body, documentId: other.id, fromStart: true }), 409, 'invalid_state');
    const long = await form(await press({ ...start, title: 'Long', signers: [{ ...signer, name: 'W'.repeat(200) }], placement: { mode: 'fields', fields: [...start.placement.fields, { signer: 'one', type: 'name', page: 1, x: 20, y: 400, width: 60, height: 20 }] } }));
    expect(long.paths).toEqual(['fields.1']);

    // The PDF of a person is not for the button of somebody else, also when that is a manager.
    const his = await bob.ok('uploadOfficeDocument', {}, t.f.bytes) as { id: string };
    const before = await requests();
    for (const person of [people.ann, { id: 'boss', name: 'Boss' }]) for (const role of ['sender', 'manager'])
      expect(await wrong({ documentId: his.id, title: 'His' }, { person, role })).toEqual([404, 'not_found', ['start.documentId']]);
    expect((await made(await press({ documentId: his.id, title: 'His', signers: [signer] }, { person: people.bob }))).request.mine).toBe(true);
    // Neither is the PDF that was filled in for a colleague.
    const filled = (await made(await press(undefined, { person: people.bob }))).request;
    expect(await wrong({ documentId: filled.documentId, title: 'His lease' })).toEqual([404, 'not_found', ['start.documentId']]);
    const stranger = await t.f.account(t.service), theirs = await stranger.client.uploadPdf(t.f.bytes, 'theirs.pdf');
    expect(await wrong({ documentId: theirs.id, title: 'Theirs' })).toEqual([404, 'not_found', ['start.documentId']]);
    expect(await requests()).toBe(before + 2);
  } finally { await close(); }
}, 120_000);

test.skipIf(!databaseUrl)('a mistake of the software is refused at once, and the version that was named is the one that opens', async () => {
  const { t, client, press, wrong, ask, admin, content, template, document, close } = await setup();
  try {
    const good = { template: { reference: 'lease' }, people: [ben], values };
    for (const [start, answer] of [
      [{ ...good, template: { reference: 'nothing' } }, [404, 'not_found', ['start.template']]],
      [{ ...good, template: { id: 'tpl_' + 'a'.repeat(26) } }, [404, 'not_found', ['start.template']]],
      [{ ...good, template: { reference: 'lease', version: 9 } }, [404, 'not_found', ['start.template.version']]],
      [{ ...good, people: [{ role: 'landlord', name: 'x' }] }, [400, 'invalid_request', ['start.people.0.role']]],
      [{ ...good, people: [ben, ben] }, [400, 'invalid_request', ['start.people.1.role']]],
      [{ ...good, values: { ...values, other: 'x' } }, [400, 'invalid_request', ['start.values.other']]],
      [{ ...good, values: { ...values, start: '1 February', rent: '£5' } }, [400, 'invalid_request', ['start.values.start', 'start.values.rent']]],
      [{ ...good, values: { ...values, address: 'x'.repeat(10_001) } }, [400, 'invalid_request', ['start.values.address', 'start.values']]],
      [{ ...good, values: { address: 'a\0b' } }, [400, 'invalid_request', ['start.values.address']]],
      [{ ...good, titel: 'x' }, [400, 'invalid_request', ['start.titel']]],
      [{ ...good, extraPeople: [] }, [400, 'invalid_request', ['start.extraPeople']]],
      [{ documentId: document.id }, [400, 'invalid_request', ['start.title']]],
      [{ documentId: 'doc_' + 'a'.repeat(26), title: 'x' }, [404, 'not_found', ['start.documentId']]],
      [{ documentId: document.id, title: 'x', signers: [{ ...signer, email: 'ben' }] }, [400, 'invalid_request', ['start.signers.0.email']]],
      [{ documentId: document.id, title: 'x', placement: { mode: 'signature_page' } }, [400, 'invalid_request', ['start.placement']]],
      [{ documentId: document.id, title: 'x', signers: [signer], placement: { mode: 'fields', fields: [{ signer: 'one', type: 'signature', page: 2, x: 20, y: 20, width: 120, height: 40 }] } }, [422, 'field_out_of_bounds', ['start.placement.fields.0']]],
    ] as const) {
      expect(await wrong(start), JSON.stringify(start).slice(0, 200)).toEqual(answer);
    }
    expect((await admin.query('SELECT count(*)::int AS n FROM esign.office_sessions')).rows[0].n).toBe(0);
    await admin.query('DELETE FROM esign.rate_limits');
    const only = await t.service.keys.createKey({ accountId: t.account.accountId, label: 'Sessions', scopes: ['sessions:create'], expiresAt: null });
    await refused(ask({ documentId: document.id, title: 'x' }, {}, only.plaintext), 403, 'insufficient_scope');
    expect((await ask(good, {}, only.plaintext)).status).toBe(201);

    // Somebody changes the template while the link is on its way: what was named is what opens.
    const early = await press(good), missing = await press({ template: { reference: 'lease' } });
    await client.saveTemplate(template.id, { ...content, title: 'New wording', baseVersion: 1 } as never);
    expect((await made(early)).request).toMatchObject({ title: 'Lease agreement', template: { version: 1 } });
    expect((await form(missing)).form).toMatchObject({ title: 'Lease agreement', template: { version: 1, title: 'Lease agreement' } });
    // The completed form has to be that version too, and being refused does not use the start up.
    const completed = (version: number) => ({ template: { id: template.id, version }, people: [ben], senderName: 'Test', title: 'Completed', message: '', expiresInDays: 30, values, fromStart: true });
    await refused(missing.call('createOfficeDraftFromTemplate', {}, completed(2)), 409, 'invalid_state');
    expect(await missing.ok('createOfficeDraftFromTemplate', {}, completed(1))).toMatchObject({ status: 'draft', template: { version: 1 } });
    const waiting = await press({ ...good, title: 'Waiting' }), unfinished = await press({ template: { reference: 'lease' }, title: 'Unfinished' });
    await client.archiveTemplate(template.id);
    for (const user of [waiting, unfinished]) await refused(user.call('openOfficeStart'), 409, 'template_archived');
    expect(await wrong(good)).toEqual([409, 'template_archived', ['start.template']]);
    expect((await t.send('POST', `/v1/templates/${template.id}/restore`, t.account.apiKey)).status).toBe(200);
    expect((await made(waiting)).request.title).toBe('Waiting');
  } finally { await close(); }
}, 120_000);

test.skipIf(!databaseUrl)('a start goes away with its session, and after erasing the request nothing of it is left', async () => {
  const { t, admin, press, ask, stored, close } = await setup();
  try {
    const start = { template: { reference: 'lease' }, people: [{ ...ben, name: 'Findme Tenant' }], values: { ...values, address: 'Findme Street' } };
    for (const end of [async (user: OfficeUser) => { await user.ok('endOffice'); }, async () => { await t.send('POST', API_ROUTES.endOfficeSessions.path, t.account.apiKey, { personId: 'ann' }); }, async () => { await t.link(people.ann, { role: 'manager' }); }]) {
      const user = await press(start);
      expect(await stored()).toContain('Findme');
      await end(user);
      expect(await stored()).not.toContain('Findme');
      await refused(user.call('openOfficeStart'), 401, 'office_session_ended');
    }
    const user = await press(start), draft = (await made(user)).request;
    await user.ok('sendOfficeRequest', { requestId: draft.id }, { documentSha256: draft.hashes.presented, placementRevision: draft.placementRevision, confirmation });
    await signFromLink(await until(() => t.f.mailbox('ben@example.com')));
    await finished(user, draft.id);
    expect(await words(await file(user, draft.id, 'sealed'))).toContain('Findme Street');
    // Somebody pressed the button again, and another link was never opened.
    await made(await press(start));
    expect((await ask(start)).status).toBe(201);
    expect(await stored()).toContain('Findme');
    await until(async () => (await admin.query('SELECT 1 FROM esign.jobs LIMIT 1')).rowCount ? undefined : true);
    await deleteRecord(admin, t.account.accountId, 'request', draft.id, 'Asked to be forgotten', draft.id, new Date().toISOString());
    const tables = (await admin.query("SELECT table_name AS name FROM information_schema.tables WHERE table_schema='esign' AND table_name<>'blobs'")).rows as { name: string }[];
    for (const { name } of tables) expect((await admin.query(`SELECT count(*)::int AS n FROM esign.${name} row WHERE row::text LIKE '%Findme%'`)).rows[0].n, name).toBe(0);
  } finally { await close(); }
}, 120_000);

test.skipIf(!databaseUrl)('the largest start that is allowed does not hold up everybody else', async () => {
  const { t, admin, client, ask, press, close } = await setup();
  try {
    const pdf = await PDFDocument.create();
    for (let n = 0; n < 200; n++) pdf.addPage([400, 600]);
    const document = await client.uploadPdf(await pdf.save(), 'long.pdf');
    const roles = Array.from({ length: 20 }, (_, index) => ({ key: 'role' + index, label: 'Role ' + index, order: 1 + index }));
    const many = Array.from({ length: 50 }, (_, index) => ({ key: 'blank' + index, label: 'Blank ' + index, kind: 'lines', required: false, boxes: [0, 1].map(more => ({ page: 1 + index * 2 + more, x: 10, y: 10, width: 380, height: 500 })) }));
    await client.createTemplate({ reference: 'large', name: 'Large', documentId: document.id, title: 'Large', roles, blanks: many, placement: { mode: 'signature_page' } } as never);
    const large = { template: { reference: 'large' }, people: roles.map(({ key }) => ({ role: key, name: 'é'.repeat(300), email: 'x'.repeat(300) })), values: Object.fromEntries(many.map(({ key }) => [key, 'ab '.repeat(66)])) };
    const own = { documentId: document.id, title: 'Long', signers: roles.map(({ key, order }) => ({ key, name: 'Wide name '.repeat(20).trim(), email: 'one@example.com', order })),
      placement: { mode: 'fields', fields: Array.from({ length: 200 }, (_, index) => ({ signer: 'role' + index % 20, type: index < 20 ? 'signature' : 'name', page: 1 + index, x: 20, y: 20, width: 300, height: 40 })) } };
    /** The quickest of a few, because a shared test machine can pause. */
    const quickest = async (work: () => Promise<void>) => {
      const times: number[] = [];
      for (let n = 0; n < 4; n++) { await admin.query('DELETE FROM esign.rate_limits'); const before = performance.now(); await work(); times.push(performance.now() - before); }
      return Math.min(...times);
    };
    const times: Record<string, number> = {};
    for (const [name, start] of Object.entries({ large, own })) {
      times[name + ' link'] = await quickest(async () => { expect((await ask(start)).status).toBe(201); });
      const user = await press(name === 'large' ? start : { ...start, signers: own.signers.map(signer => ({ ...signer, name: 'W'.repeat(200) })) });
      times[name + ' form'] = await quickest(async () => { await form(user); });
    }
    // Far more keys than there can be blanks are refused before anything is done with them.
    const crowd = JSON.stringify({ person: people.ann, start: { ...large, values: Object.fromEntries(Array.from({ length: 4_900 }, (_, index) => ['k' + index, ''])) } });
    times.crowd = await quickest(async () => {
      const response = await fetch(t.base + API_ROUTES.createOfficeSession.path, { method: 'POST', headers: { authorization: 'Bearer ' + t.account.apiKey, 'content-type': 'application/json' }, body: crowd });
      expect(response.status).toBe(400);
      expect((await response.text()).length).toBeLessThan(1000);
    });
    console.log('milliseconds', JSON.stringify(times));
    for (const [name, time] of Object.entries(times)) expect(time, name).toBeLessThan(400);
  } finally { await close(); }
}, 120_000);
