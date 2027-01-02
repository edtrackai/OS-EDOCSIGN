import { randomUUID } from 'node:crypto';
import { request } from 'node:http';
import pg from 'pg';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { expect, test } from 'vitest';
import { databaseUrl } from '../../store/__tests__/database.js';
import { until } from '../../__tests__/integration-fixture.js';
import { createPostgresBlobStore, deleteRecord } from '../../store/index.js';
import { createSigningService, realClock, realIds } from '../../lifecycle/index.js';
import { createPdfEngine } from '../../pdf/index.js';
import { API_ROUTES, SENDER_CONFIRMATION, type Caller, type CreateRequestFromTemplateInput, type OfficeRequest, type SignatureRequest, type Template } from '../../contract/index.js';
import { signFromLink } from '../../../examples/outside-client/client.mjs';
import { file, finished, officeFixture, people, refused, words } from './fixture.js';

const senderConfirmation = { version: SENDER_CONFIRMATION.version, accepted: true as const, confirmedBy: 'Software user' };
const ben = { role: 'tenant', name: 'Ben Tenant', email: 'ben@example.com' };
const box = (y: number, extra: object = {}) => ({ page: 1, x: 140, y, width: 200, height: 20, ...extra });
const blanks = [
  { key: 'address', label: 'Address of the flat', kind: 'text', required: true, size: 11, boxes: [box(60), box(300)] },
  { key: 'start', label: 'First day', kind: 'date', required: true, size: 11, boxes: [box(100)] },
  { key: 'rent', label: 'Rent each month', kind: 'money', required: true, size: 11, symbol: '£', boxes: [box(140)] },
  { key: 'extras', label: 'Anything else', kind: 'lines', required: false, size: 9, boxes: [box(180, { height: 60 })] },
];
const values = { address: '4 Main Street', start: '2027-02-01', rent: '1250.5' };

async function form() {
  const pdf = await PDFDocument.create(), font = await pdf.embedFont(StandardFonts.Helvetica), page = pdf.addPage([400, 600]);
  for (const [word, y] of [['Address', 60], ['First day', 100], ['Rent', 140]] as const) {
    page.drawText(word, { x: 20, y: 600 - y - 16, size: 12, font });
    page.drawText('.'.repeat(50), { x: 140, y: 600 - y - 16, size: 12, font });
  }
  return pdf.save();
}

async function setup() {
  const t = await officeFixture();
  const admin = new pg.Client({ connectionString: t.f.db.adminUrl });
  await admin.connect();
  const boss = await t.open({ id: 'boss', name: 'Boss' }, { role: 'manager' });
  const ann = await t.open(people.ann), bob = await t.open(people.bob);
  const document = await boss.ok('uploadOfficeDocument', { query: '?filename=lease.pdf' }, await form()) as { id: string; presentedSha256: string };
  const content = { name: 'Lease', documentId: document.id, title: 'Lease agreement', message: 'Please sign.', expiresInDays: 30, roles: [{ key: 'tenant', label: 'Tenant', order: 1 }],
    placement: { mode: 'fields' as const, fields: [{ signer: 'tenant', type: 'signature' as const, page: 1, x: 20, y: 500, width: 120, height: 40 }] }, blanks };
  const template = await boss.ok('createOfficeTemplate', {}, content) as Template;
  const use = (extra: Record<string, unknown> = {}) => ({ template: { id: template.id, version: 1 }, people: [ben], senderName: 'Example Ltd', title: 'Lease agreement', message: '', expiresInDays: 30, values, ...extra });
  const correct = (old: OfficeRequest, extra: Record<string, unknown> = {}) => ({ documentId: old.documentId, title: old.title, senderName: old.senderName, replaces: old.id,
    signers: old.signers.map(({ key, name, email, order }) => ({ key, name, email, order })), ...extra });
  const count = async () => (await admin.query(`SELECT (SELECT count(*)::int FROM esign.documents) AS documents, (SELECT count(*)::int FROM esign.blobs) AS blobs,
    (SELECT count(*)::int FROM esign.requests) AS requests, (SELECT count(*)::int FROM esign.evidence) AS evidence, (SELECT count(*)::int FROM esign.idempotency) AS answers`)).rows[0];
  return { t, admin, boss, ann, bob, document, content, template, use, correct, count, async close() { await admin.end(); await t.close(); } };
}

test.skipIf(!databaseUrl)('the signer signs exactly the PDF that was filled in, and the evidence says with what', async () => {
  const { t, admin, boss, ann, document, content, template, use, count, close } = await setup();
  try {
    expect(template).toMatchObject({ ...content });
    expect((await ann.ok('getOfficeTemplate', { templateId: template.id })).blanks).toEqual(blanks);
    const before = await count();
    const draft = await ann.ok('createOfficeDraftFromTemplate', {}, use(), 'same') as OfficeRequest;
    expect(draft).toMatchObject({ status: 'draft', mine: true, warnings: [], template: { id: template.id, version: 1, values } });
    expect(draft.documentId).not.toBe(document.id);
    expect(draft.hashes.presented).not.toBe(document.presentedSha256);
    expect(draft.hashes.original).toBe(draft.hashes.presented);
    // One new document with one file, and repeating the call makes nothing new.
    const after = await count();
    expect([after.documents - before.documents, after.blobs - before.blobs, after.requests - before.requests, after.answers - before.answers]).toEqual([1, 1, 1, 1]);
    expect((await ann.ok('createOfficeDraftFromTemplate', {}, use(), 'same')).id).toBe(draft.id);
    await refused(ann.call('createOfficeDraftFromTemplate', {}, use({ values: { ...values, rent: '1' } }), 'same'), 409, 'idempotency_conflict');
    expect(await count()).toEqual(after);
    const stored = (await admin.query('SELECT data FROM esign.documents WHERE id=$1', [draft.documentId])).rows[0].data;
    expect(stored).toMatchObject({ ownerId: 'ann', filename: 'lease.pdf', filled: { id: template.id, version: 1, values } });

    const shown = await file(ann, draft.id, 'presented'), text = await words(shown);
    for (const printed of ['4 Main Street', '1 February 2027', '£1,250.50']) expect(text).toContain(printed);
    expect(text.split('4 Main Street')).toHaveLength(3);
    // The template has none of it: not in its PDF, and not in what it keeps for good.
    expect(await words(new Uint8Array(await (await boss.call('readOfficeDocument', { documentId: document.id })).arrayBuffer()))).not.toContain('Main Street');
    expect(JSON.stringify((await admin.query('SELECT data FROM esign.template_versions')).rows)).not.toContain('Main Street');

    await ann.ok('sendOfficeRequest', { requestId: draft.id }, ann.seen(draft));
    const signing = await signFromLink(await until(() => t.f.mailbox(ben.email)));
    expect(signing.documentSha256).toBe(draft.hashes.presented);
    const done = await finished(ann, draft.id);
    expect(done.hashes).toMatchObject({ original: draft.hashes.presented, presented: draft.hashes.presented });
    expect(Buffer.from(await file(ann, draft.id, 'original')).equals(Buffer.from(shown))).toBe(true);
    const sealed = await words(await file(ann, draft.id, 'sealed'));
    for (const printed of ['4 Main Street', '1 February 2027', '£1,250.50']) expect(sealed).toContain(printed);
    const evidence = await ann.ok('listOfficeEvidence', { requestId: draft.id }) as { type: string; template?: unknown }[];
    expect(evidence.filter(event => event.template)).toEqual([expect.objectContaining({ type: 'created', template: { id: template.id, version: 1, values } })]);
    const certificate = await words(await file(ann, draft.id, 'certificate'));
    expect(certificate).toContain(`made from template ${template.id}, version 1`);
    expect(certificate).toContain('Filled in for address: “4 Main Street”');
    expect(certificate).not.toMatch(/uploaded original/i);
    const proof = JSON.parse(Buffer.from(await file(ann, draft.id, 'proof')).toString()) as { payload: string };
    expect(Buffer.from(proof.payload, 'base64url').toString().split(draft.hashes.presented)).toHaveLength(3);
  } finally { await close(); }
}, 90_000);

test.skipIf(!databaseUrl)('software fills in a template too, and what cannot be used is refused before anything is stored', async () => {
  const { t, boss, ann, content, template, use, count, close } = await setup();
  try {
    const wrong = async (given: Record<string, unknown> | undefined, ...paths: string[]) => {
      const before = await count();
      for (const response of [await ann.call('createOfficeDraftFromTemplate', {}, use({ values: given })),
        await t.send('POST', API_ROUTES.createRequestFromTemplate.path, t.account.apiKey, { template: { id: template.id }, people: [ben], senderName: 'Example Ltd', senderConfirmation, values: given })]) {
        const { error } = await response.json() as { error: { code: string; issues: { path: string }[] } };
        expect([response.status, error.code, error.issues.map(issue => issue.path)]).toEqual([400, 'invalid_request', paths]);
      }
      expect(await count()).toEqual(before);
    };
    await wrong(undefined, 'values.address', 'values.start', 'values.rent');
    await wrong({ ...values, start: '2027-02-30', rent: '1,250' }, 'values.start', 'values.rent');
    await wrong({ ...values, colour: 'red' }, 'values.colour');
    await wrong({ ...values, address: 'A very long address that does not fit there' }, 'values.address');
    await wrong({ ...values, address: 5 }, 'values.address');
    await wrong(JSON.parse('{"address":"4 Main Street","start":"2027-02-01","rent":"1","__proto__":"x"}'), 'values.__proto__');
    await wrong({ ...values, address: 'x'.repeat(6000), extras: 'y'.repeat(6000) }, 'values');

    const made = await t.account.client.createRequestFromTemplate({ template: { id: template.id }, people: [ben], senderName: 'Example Ltd', senderConfirmation, values: { ...values, address: '4 王 Street', extras: '' } });
    expect(made).toMatchObject({ status: 'in_progress', template: { id: template.id, version: 1, values: { ...values, address: '4 王 Street' } },
      warnings: [{ code: 'value_printed_as_codes', blank: 'address', printed: '4 [U+738B] Street' }] });
    expect(await words(await t.account.client.download(made.id, 'presented'))).toContain('4 [U+738B] Street');
    // The PDF stays what it is when software uses it for another request.
    const again = await t.account.client.createRequest({ documentId: made.documentId, title: 'Again', senderName: 'Example Ltd', signers: [{ key: 'one', name: 'Ben', email: ben.email, order: 1 }], senderConfirmation });
    expect(again.template).toEqual(made.template);

    // A template without blanks takes no texts, and works as it always did.
    const { blanks: _blanks, ...plain } = content;
    const old = await boss.ok('createOfficeTemplate', {}, plain) as Template;
    expect(old).not.toHaveProperty('blanks');
    expect(await boss.ok('createOfficeTemplate', {}, { ...plain, blanks: [] })).not.toHaveProperty('blanks');
    const sizes = await count();
    const simple = await ann.ok('createOfficeDraftFromTemplate', {}, use({ template: { id: old.id, version: 1 }, values: undefined })) as OfficeRequest;
    expect([simple.documentId, simple.template]).toEqual([plain.documentId, { id: old.id, version: 1 }]);
    await refused(ann.call('createOfficeDraftFromTemplate', {}, use({ template: { id: old.id, version: 1 } })), 400, 'invalid_request');
    expect(await count()).toMatchObject({ documents: sizes.documents, blobs: sizes.blobs, requests: sizes.requests + 1 });
  } finally { await close(); }
}, 90_000);

test.skipIf(!databaseUrl)('blanks are checked when a template is saved, and a filled-in PDF never becomes one', async () => {
  const { t, boss, ann, content, template, use, count, close } = await setup();
  try {
    const only = (extra: object) => [{ ...blanks[0], ...extra }];
    const before = await count();
    for (const [changed, path] of [
      [{ blanks: [blanks[0], blanks[0]] }, 'blanks.1.key'],
      [{ blanks: only({ boxes: [box(60), box(70)] }) }, 'blanks.0.boxes.1'],
      [{ blanks: only({ boxes: [box(490, { x: 20 })] }) }, 'blanks.0.boxes.0'],
      [{ blanks: only({ boxes: [box(590)] }) }, 'blanks.0.boxes.0'],
      [{ blanks: only({ boxes: [box(60, { x: 10 })] }) }, 'blanks.0.boxes.0'],
      [{ blanks: only({ key: '__proto__' }) }, 'blanks.0.key'],
      [{ blanks: only({ symbol: '£' }) }, 'blanks.0.symbol'],
    ] as const) {
      const response = await boss.call('saveOfficeTemplate', { templateId: template.id }, { ...content, baseVersion: 1, ...changed });
      const { error } = await response.json() as { error: { code: string; issues: { path: string }[] } };
      expect([response.status, error.code, error.issues[0]?.path], JSON.stringify(changed)).toEqual([400, 'invalid_request', path]);
    }
    await refused(ann.call('createOfficeTemplate', {}, content), 403, 'insufficient_scope');
    expect(await count()).toEqual(before);
    expect((await boss.ok('saveOfficeTemplate', { templateId: template.id }, { ...content, baseVersion: 1, blanks: only({}) }, 'save')).version).toBe(2);
    expect((await boss.ok('saveOfficeTemplate', { templateId: template.id }, { ...content, baseVersion: 1, blanks: only({}) }, 'save')).version).toBe(2);
    await refused(boss.call('saveOfficeTemplate', { templateId: template.id }, { ...content, baseVersion: 1 }), 409, 'template_changed');

    const draft = await ann.ok('createOfficeDraftFromTemplate', {}, use()) as OfficeRequest;
    for (const body of [{ ...content, documentId: draft.documentId }, { ...content, documentId: draft.documentId, blanks: undefined }]) {
      const response = await boss.call('createOfficeTemplate', {}, body);
      expect([response.status, (await response.json() as any).error.issues[0].path]).toEqual([400, 'documentId']);
      await refused(t.send('POST', '/v1/templates', t.account.apiKey, body), 400, 'invalid_request');
    }
  } finally { await close(); }
}, 90_000);

test.skipIf(!databaseUrl)('a correction fills the same version in again and keeps the boxes that were moved', async () => {
  const { t, admin, boss, ann, bob, template, content, use, correct, count, close } = await setup();
  try {
    const first = await ann.ok('createOfficeDraftFromTemplate', {}, use()) as OfficeRequest;
    expect((await ann.ok('getOfficeRequest', { requestId: first.id })).blanks).toEqual(blanks);
    await ann.ok('saveOfficePlacement', { requestId: first.id }, { revision: 0, placement: { mode: 'fields', fields: [{ signer: 'tenant', type: 'signature', page: 1, x: 200, y: 520, width: 100, height: 30 }] } });
    // A newer version, or a template that was put away, changes nothing for a draft that exists.
    await boss.ok('saveOfficeTemplate', { templateId: template.id }, { ...content, baseVersion: 1, blanks: undefined });
    await boss.ok('archiveOfficeTemplate', { templateId: template.id });
    await refused(ann.call('createOfficeDraftFromTemplate', {}, use()), 409, 'template_archived');

    const newer = { ...values, address: '5 High Street', extras: 'No pets' };
    await refused(bob.call('createOfficeDraft', {}, correct(first, { values: newer })), 404, 'not_found');
    // A manager can read the draft of somebody else but not correct it, and that is refused before the texts are read.
    for (const wrong of [newer, { rent: 'x' }]) await refused(boss.call('createOfficeDraft', {}, correct(first, { values: wrong })), 404, 'not_found');
    await refused(ann.call('createOfficeTemplate', {}, { ...content, blanks: [{ ...blanks[1], boxes: [{ ...blanks[1]!.boxes[0], page: 9 }] }] }), 403, 'insufficient_scope');
    await refused(boss.call('createOfficeDraft', {}, correct(first, { values: newer })), 404, 'not_found');
    const other = await ann.ok('uploadOfficeDocument', {}, t.f.bytes);
    for (const body of [correct(first, { values: { ...newer, start: '' } }), correct(first, { values: newer, documentId: other.id }), correct(first, { values: newer, replaces: undefined })]) {
      const response = await ann.call('createOfficeDraft', {}, body);
      expect([response.status, (await response.json() as any).error.issues[0].path]).toEqual([400, expect.stringMatching(/^values/)]);
    }
    const sizes = await count();
    const second = await ann.ok('createOfficeDraft', {}, correct(first, { title: 'Corrected', values: newer })) as OfficeRequest;
    expect(second).toMatchObject({ title: 'Corrected', template: { id: template.id, version: 1, values: newer }, placement: { fields: [{ x: 200, y: 520 }] } });
    expect(await count()).toMatchObject({ documents: sizes.documents + 1, blobs: sizes.blobs + 1, requests: sizes.requests + 1 });
    const text = await words(await file(ann, second.id, 'presented'));
    expect(text).toContain('5 High Street'); expect(text).toContain('No pets'); expect(text).not.toContain('Main Street');
    expect((await ann.ok('getOfficeRequest', { requestId: first.id })).status).toBe('voided');
    // The draft that was replaced still shows its own PDF.
    expect(await words(await file(ann, first.id, 'presented'))).toContain('4 Main Street');

    // Without other texts there is no reason for another PDF.
    const third = await ann.ok('createOfficeDraft', {}, correct(second, { title: 'Third', values: { ...newer, address: ' 5 High Street ' } })) as OfficeRequest;
    const fourth = await ann.ok('createOfficeDraft', {}, correct(third, { title: 'Fourth' })) as OfficeRequest;
    expect([third.documentId, fourth.documentId, fourth.template]).toEqual([second.documentId, second.documentId, second.template]);
    // With another PDF it is no longer the template's document.
    const plain = await ann.ok('createOfficeDraft', {}, correct(fourth, { documentId: other.id })) as OfficeRequest;
    expect(plain).not.toHaveProperty('template');

    // Erasing a request takes the PDF that was filled in for it along, once nothing else uses it.
    const erase = (id: string) => deleteRecord(admin, t.account.accountId, 'request', id, 'Asked to be forgotten', id, new Date().toISOString());
    const left = async (id: string) => (await admin.query('SELECT (SELECT count(*) FROM esign.documents WHERE id=$1)::int + (SELECT count(*) FROM esign.blobs WHERE starts_with(id,$1))::int AS n', [id])).rows[0].n;
    await erase(first.id);
    expect(await left(first.documentId)).toBe(0);
    await erase(second.id); await erase(third.id);
    expect(await left(second.documentId)).toBe(2);
    await erase(fourth.id);
    expect(await left(second.documentId)).toBe(0);
    await ann.ok('voidOfficeRequest', { requestId: plain.id }, { reason: 'Not needed', onlyDraft: true });
    await erase(plain.id);
    expect(await left(other.id)).toBe(3);
    expect(JSON.stringify((await admin.query('SELECT data FROM esign.evidence UNION ALL SELECT data FROM esign.idempotency UNION ALL SELECT data FROM esign.documents UNION ALL SELECT data FROM esign.requests UNION ALL SELECT data FROM esign.jobs')).rows)).not.toMatch(/Main Street|High Street/);
  } finally { await close(); }
}, 120_000);

test.skipIf(!databaseUrl)('what changes while the PDF is made counts, and a failure leaves nothing behind', async () => {
  const { t, admin, boss, ann, template, content, use, correct, count, close } = await setup();
  const blobs = await createPostgresBlobStore({ connectionString: t.f.db.serviceUrl });
  try {
    const engine = createPdfEngine();
    let meanwhile = async () => {};
    const signing = (limits: object = {}) => createSigningService({ store: t.service.store, blobs, pdf: { ...engine, async fill(...args) { const made = await engine.fill(...args); await meanwhile(); return made; } },
      clock: realClock, ids: realIds, linkKey: 'x'.repeat(32), baseUrl: t.base, mailer: { async send() {} }, logger: { info() {}, warn() {}, error() {} }, proofSigner: { sign: () => '', keys: () => [] }, ...limits });
    const caller: Caller = { accountId: t.account.accountId, apiKeyId: realIds.next('apiKey'), scopes: [] };
    const nobody = { ip: null, userAgent: null };
    const input = { template: { id: template.id }, people: [ben], extraPeople: [], signaturePage: false, senderName: 'Example Ltd', metadata: {}, send: true, senderConfirmation, values } as CreateRequestFromTemplateInput;
    const nothing = async (work: () => Promise<unknown>, code: string) => {
      const before = await count();
      await expect(work()).rejects.toMatchObject({ code });
      const { answers: _a, evidence: _e, ...after } = await count();
      expect(before).toMatchObject(after);
    };
    // Somebody saves a version without blanks: the PDF still belongs to the version that it was made from.
    meanwhile = async () => { await boss.ok('saveOfficeTemplate', { templateId: template.id }, { ...content, baseVersion: 1, blanks: undefined, placement: { mode: 'signature_page' } }); };
    const pinned: SignatureRequest = await signing().createRequestFromTemplate(caller, { ...input, send: false }, nobody);
    expect([pinned.template, pinned.placement.mode]).toEqual([{ id: template.id, version: 1, values }, 'fields']);
    await boss.ok('saveOfficeTemplate', { templateId: template.id }, { ...content, baseVersion: 2 });
    meanwhile = async () => { await boss.ok('archiveOfficeTemplate', { templateId: template.id }); };
    await nothing(() => signing().createRequestFromTemplate(caller, input, nobody), 'template_archived');
    await boss.ok('restoreOfficeTemplate', { templateId: template.id });
    meanwhile = async () => {};
    // The new file counts as well as the room that its request needs.
    const { size } = await signing().readFile(caller, pinned.id, 'presented'), { used } = (await admin.query('SELECT sum(octet_length(bytes))::int AS used FROM esign.blobs')).rows[0];
    const room = used + 1572864 + 1048576 + 2 * size;
    await nothing(() => signing({ accountStorageBytes: room - 1000 }).createRequestFromTemplate(caller, { ...input, send: false }, nobody), 'storage_limit');
    await signing({ accountStorageBytes: room + 1000 }).createRequestFromTemplate(caller, { ...input, send: false }, nobody);
    await nothing(() => signing({ accountEmailsPerDay: 1 }).createRequestFromTemplate(caller, { ...input, extraPeople: [{ key: 'two', name: 'Two', email: 'two@example.com', order: 1 }], signaturePage: true }, nobody), 'email_limit');
    // Without the PDF that it needs, nothing is made from the template's own one.
    await nothing(() => t.service.store.forAccount(caller.accountId, tx => signing().createRequestFromTemplate(caller, input, nobody, tx)), 'internal_error');

    // A draft that was sent while its correction was made stays sent.
    const draft = await ann.ok('createOfficeDraftFromTemplate', {}, use()) as OfficeRequest;
    meanwhile = async () => { await ann.ok('sendOfficeRequest', { requestId: draft.id }, ann.seen(draft)); };
    const person = { ...people.ann, role: 'sender' as const };
    await nothing(() => signing().createOfficeDraft({ ...caller, person }, { ...correct(draft, { expiresInDays: 30, values: { ...values, address: 'Elsewhere' } }) } as never, {}, nobody), 'invalid_state');
    expect((await ann.ok('getOfficeRequest', { requestId: draft.id })).status).toBe('in_progress');

    // Two calls with one key at the same time make one document, and a key that failed can be used again.
    const key = randomUUID(), before = await count();
    const both = await Promise.all([1, 2].map(() => ann.call('createOfficeDraftFromTemplate', {}, use(), key)));
    expect(both.map(response => response.status).sort()).toEqual([201, 409]);
    expect(await count()).toMatchObject({ documents: before.documents + 1, requests: before.requests + 1, answers: before.answers + 1 });
  } finally { await blobs.close(); await close(); }
}, 120_000);

test.skipIf(!databaseUrl)('making a PDF takes an upload place, and a call that got none can be repeated with its key', async () => {
  const { t, admin, boss, ann, bob, content, use, count, close } = await setup();
  const slow: ReturnType<typeof request>[] = [];
  try {
    const { blanks: _blanks, ...plain } = content;
    const old = await boss.ok('createOfficeTemplate', {}, plain) as Template;
    // Two people of the company send a file that never ends, and again when the check below was there first.
    const hold = (token: string) => {
      const upload = request(t.base + '/office/documents?filename=slow.pdf', { method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/pdf', 'idempotency-key': randomUUID(), 'content-length': 1000 } });
      upload.on('error', () => {});
      upload.once('response', answer => { answer.resume(); hold(token); });
      upload.write('%PDF');
      slow.push(upload);
    };
    for (const { token, call } of [boss, bob]) {
      hold(token);
      // Nobody can send two files at once, so this is refused as soon as the first has its place.
      await until(async () => { const second = await call('uploadOfficeDocument', {}, t.f.bytes); await second.arrayBuffer(); return second.status === 503 || undefined; });
    }
    const before = await count();
    await refused(ann.call('createOfficeDraftFromTemplate', {}, use(), 'again'), 503, 'unavailable');
    expect(await count()).toEqual(before);
    // Nothing is drawn without blanks, so that needs no place.
    await ann.ok('createOfficeDraftFromTemplate', {}, use({ template: { id: old.id, version: 1 }, values: undefined }));
    for (const upload of slow) upload.destroy();
    const made = await until(async () => { const response = await ann.call('createOfficeDraftFromTemplate', {}, use(), 'again'); return response.status === 201 ? await response.json() as OfficeRequest : undefined; });
    expect(made.template!.values).toEqual(values);
    expect((await admin.query("SELECT count(*)::int AS n FROM esign.idempotency WHERE data->'response'='null'::jsonb")).rows[0].n).toBe(0);
  } finally { for (const upload of slow) upload.destroy(); await close(); }
}, 60_000);

test.skipIf(!databaseUrl)('a key or a session that ends while the PDF is made saves nothing', async () => {
  const { t, admin, use, count, close } = await setup();
  const working = async () => (await admin.query("SELECT 1 FROM esign.idempotency WHERE data->'response'='null'::jsonb")).rowCount;
  try {
    const key = async () => {
      const own = await t.service.keys.createKey({ accountId: t.account.accountId, label: 'Short', scopes: ['requests:write'], expiresAt: null });
      return { call: () => t.send('POST', API_ROUTES.createRequestFromTemplate.path, own.plaintext, { ...use({ message: undefined }), senderConfirmation }),
        end: () => t.service.keys.revokeKey(t.account.accountId, own.apiKeyId) };
    };
    const session = async () => {
      const cat = await t.open({ id: 'cat', name: 'Cat' });
      return { call: () => cat.call('createOfficeDraftFromTemplate', {}, use()), end: () => cat.ok('endOffice') };
    };
    for (const [make, code] of [[key, 'unauthorized'], [session, 'office_session_ended']] as const) {
      const before = await count();
      // The PDF can be ready before the end of the key is. Then this says nothing yet.
      for (let tries = 1; ; tries++) {
        const { call, end } = await make(), started = Date.now();
        let answered = false;
        const answer = call().finally(() => { answered = true; });
        while (!answered && !await working()) expect(Date.now() - started).toBeLessThan(20_000);
        await end();
        const inTime = !answered, response = await answer;
        if (response.status === 201 && tries < 5) { await response.arrayBuffer(); Object.assign(before, await count()); continue; }
        expect(inTime).toBe(true);
        await refused(response, 401, code);
        break;
      }
      expect(await count()).toEqual(before);
    }
  } finally { await close(); }
}, 60_000);

test.skipIf(!databaseUrl)('the longest texts can still be signed to the end, and erasing the request leaves nothing of them', async () => {
  const { t, admin, boss, ann, use, close } = await setup();
  try {
    const pdf = await PDFDocument.create();
    for (let n = 0; n < 4; n++) pdf.addPage([820, 820]);
    const document = await boss.ok('uploadOfficeDocument', { query: '?filename=long.pdf' }, await pdf.save()) as { id: string };
    const long = [1, 2, 3, 4].map(page => ({ key: 'part' + page, label: 'Part ' + page, kind: 'lines', size: 6, boxes: [{ page, x: 10, y: 10, width: 800, height: 800 }] }));
    const template = await boss.ok('createOfficeTemplate', {}, { name: 'Long', documentId: document.id, title: 'Long', roles: [{ key: 'tenant', label: 'Tenant', order: 1 }], blanks: long }) as Template;
    const blobs = async () => (await admin.query('SELECT id FROM esign.blobs ORDER BY id')).rows;
    const before = await blobs();
    // None of these letters is in the font, so each is printed as a code of eight.
    const values = Object.fromEntries(long.map(({ key }) => [key, 'Findme ' + '\u738b'.repeat(2493)]));
    const wanted = use({ template: { id: template.id, version: 1 }, values });
    await refused(ann.call('createOfficeDraftFromTemplate', {}, { ...wanted, values: { ...values, part1: values.part1 + 'x' } }), 400, 'invalid_request');
    const draft = await ann.ok('createOfficeDraftFromTemplate', {}, wanted) as OfficeRequest;
    expect(draft.warnings.map(({ code }) => code)).toEqual(Array(4).fill('value_printed_as_codes'));
    await ann.ok('sendOfficeRequest', { requestId: draft.id }, ann.seen(draft));
    await signFromLink(await until(() => t.f.mailbox('ben@example.com')));
    await finished(ann, draft.id);
    expect((await words(await file(ann, draft.id, 'sealed'))).split('Findme')).toHaveLength(5);
    expect((await words(await file(ann, draft.id, 'certificate'))).split('Findme').length).toBeGreaterThan(4);

    await until(async () => (await admin.query("SELECT 1 FROM esign.jobs LIMIT 1")).rowCount ? undefined : true);
    await deleteRecord(admin, t.account.accountId, 'request', draft.id, 'Asked to be forgotten', draft.id, new Date().toISOString());
    expect(await blobs()).toEqual(before);
    const tables = (await admin.query("SELECT table_name AS name FROM information_schema.tables WHERE table_schema='esign' AND table_name<>'blobs'")).rows as { name: string }[];
    expect(tables.length).toBeGreaterThan(10);
    for (const { name } of tables) expect((await admin.query(`SELECT count(*)::int AS n FROM esign.${name} row WHERE row::text LIKE '%Findme%'`)).rows[0].n, name).toBe(0);
  } finally { await close(); }
}, 120_000);
