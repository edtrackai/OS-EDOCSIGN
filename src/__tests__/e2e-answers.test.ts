import { expect, it } from 'vitest';
import pg from 'pg';
import { databaseUrl } from '../store/__tests__/database.js';
import { deleteRecord } from '../store/index.js';
import { endFailedCommand } from '../cli/index.js';
import { realIds } from '../lifecycle/index.js';
import { ANSWERS_CONSENT_VERSION, LIMITS, SENDER_CONFIRMATION, SIGNER_CONSENT_VERSION, type SigningView, type SubmitSignatureInput } from '../contract/index.js';
import { signFromLink } from '../../examples/outside-client/client.mjs';
import { integration, until } from './integration-fixture.js';
import { words } from '../office/__tests__/fixture.js';
import { identity, keyPem, pem } from '../pdf-signature/__tests__/certificates.js';
import { opensslAccepts } from '../pdf-signature/__tests__/judge.js';

const place = (x: number, y: number, width = 150, height = 20) => ({ page: 1, x, y, width, height });
const senderConfirmation = { version: SENDER_CONFIRMATION.version, accepted: true as const, confirmedBy: 'Sender' };
const people = [['ann', 1], ['bea', 1], ['col', 2], ['dan', 3]] as const;
const signers = people.map(([key, order]) => ({ key, name: key + ' Signer', email: key + '@example.com', order }));
const signature = people.map(([signer], n) => ({ signer, type: 'signature' as const, ...place(20 + n * 130, 700, 120, 40) }));
const input = (signer: string, key: string, kind: 'text' | 'lines' | 'date' | 'money' | 'checkbox', box: object, more = {}) => ({ signer, key, kind, label: `${signer} ${key}`, required: true, size: 11, boxes: [box], ...more }) as never;
const placement = {
  mode: 'fields' as const, fields: [...signature, { signer: 'ann', type: 'initials' as const, ...place(20, 600, 40) }, { signer: 'col', type: 'initials' as const, ...place(70, 600, 40) }],
  inputs: [input('ann', 'note', 'lines', place(20, 20, 200, 60)), input('ann', 'news', 'checkbox', place(20, 100, 10, 10), { required: false }),
    input('bea', 'note', 'text', place(300, 20)), input('bea', 'agreed', 'checkbox', place(300, 100, 10, 10)), input('col', 'from', 'date', place(20, 200))],
};

async function fixture(env = {}) {
  const f = await integration(env), service = await f.start(), account = await f.account(service);
  const admin = new pg.Client({ connectionString: f.db.adminUrl });
  await admin.connect();
  const document = await account.client.uploadPdf(f.bytes, 'test.pdf');
  const create = (more = {}) => account.client.createRequest({ documentId: document.id, title: 'Title', senderName: 'Sender', signers, placement, senderConfirmation, ...more });
  async function link(who: string) {
    const url = new URL(await until(() => f.mailbox(who + '@example.com'))), token = url.hash.slice(3), path = f.config.baseUrl + '/link' + url.pathname;
    const call = async (method: string, tail = '', body?: unknown) => {
      const response = await fetch(path + tail, { method, headers: { authorization: 'Bearer ' + token, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
      return { status: response.status, text: response.headers.get('content-type')?.includes('json') ? await response.text() : (await response.arrayBuffer(), '') };
    };
    const view = async () => JSON.parse((await call('GET')).text) as SigningView;
    const shown = await view();
    await call('GET', '/document');
    const sign = async (body: object) => {
      const { status, text } = await call('POST', '', { signature: { method: 'typed', typedName: shown.signerName }, consent: { version: shown.consent.version, accepted: true },
        documentSha256: shown.documentSha256, printedDate: shown.printedDate, earlierAnswersSha256: shown.earlierAnswersSha256, ...body } satisfies Partial<SubmitSignatureInput>);
      return status === 204 ? 'signed' : (JSON.parse(text).error.issues as { path: string }[]).map(({ path }) => path).sort();
    };
    return { url: url.href, call, view, shown, sign };
  }
  return { f, service, ...account, admin, document, create, link, close: async () => { await admin.end(); await f.close(); } };
}

it.skipIf(!databaseUrl)('records what signers fill in, and shows it only to those who sign later', async () => {
  const t = await fixture();
  try {
    const made = await t.create(), ann = await t.link('ann'), bea = await t.link('bea');
    expect([ann.shown.consent.version, ann.shown.initials, ann.shown.inputs?.map(({ key, size }) => [key, size])]).toEqual([ANSWERS_CONSENT_VERSION, { proposal: 'AS' }, [['note', 11], ['news', 11]]]);
    expect(bea.shown.initials).toBeUndefined();
    expect(bea.shown.otherInputs?.map(({ signerName, label, answer }) => [signerName, label, answer])).toEqual([['ann Signer', 'ann note', undefined], ['ann Signer', 'ann news', undefined], ['col Signer', 'col from', undefined]]);

    const preview = await ann.call('POST', '/answers', { answers: { note: 'Findme one\nFindme two' }, initials: 'Findme' });
    expect(JSON.parse(preview.text)).toMatchObject({ lines: [{ text: 'Findme one', page: 1 }, { text: 'Findme two' }], issues: [{ path: 'initials' }] });
    expect((await t.client.getRequest(made.id)).signers.every(signer => signer.answers === undefined)).toBe(true);

    // Refused without anything being saved, and the old sentence is not enough.
    expect(await ann.sign({})).toEqual(['answers.note', 'initials']);
    expect(await ann.sign({ answers: { note: 'x', agreed: true }, initials: 'AS' })).toEqual(['answers.agreed']);
    expect(await ann.sign({ answers: { note: 'x' }, initials: 'AS', consent: { version: SIGNER_CONSENT_VERSION, accepted: true } })).toEqual(['consent.version']);
    expect(await ann.sign({ answers: { note: 'x' }, initials: 'AS', earlierAnswersSha256: undefined })).toEqual(['earlierAnswersSha256']);
    expect(await ann.sign({ answers: { note: 'Findme one' }, initials: 'AS' })).toBe('signed');

    // The same turn: nothing of it is visible, also not after signing.
    expect(JSON.stringify(await bea.view())).not.toContain('Findme');
    expect(await bea.sign({ answers: { note: 'Findme 王', agreed: true } })).toBe('signed');

    const col = await t.link('col');
    expect(col.shown.otherInputs?.map(({ answer }) => answer)).toEqual(['Findme one', false, 'Findme 王', true]);
    expect(col.shown.earlierLines?.map(({ text }) => text)).toEqual(['Findme one', 'AS', 'Findme [U+738B]']);
    expect(col.shown.otherFields.filter(({ type }) => type === 'initials').map(({ text }) => text)).toEqual(['AS']);
    expect(await col.sign({ answers: { from: '2027-02-30' }, initials: 'CS' })).toEqual(['answers.from']);
    // Somebody who saw something else cannot agree to this.
    expect(await col.sign({ answers: { from: '2027-02-28' }, initials: 'CS', earlierAnswersSha256: ann.shown.earlierAnswersSha256 })).toEqual(['earlierAnswersSha256']);
    await signFromLink(col.url, undefined, { answers: { from: '2027-02-28' }, initials: 'CS' });

    // Somebody who fills in nothing still agrees to what the others filled in.
    const dan = await t.link('dan');
    expect([dan.shown.inputs, dan.shown.consent.version, dan.shown.otherInputs?.at(-1)?.answer]).toEqual([[], ANSWERS_CONSENT_VERSION, '2027-02-28']);

    expect((await t.client.getRequest(made.id)).signers.map(({ answers }) => answers)).toEqual([{ note: 'Findme one', news: false }, { note: 'Findme 王', agreed: true }, { from: '2027-02-28' }, undefined]);
    const signed = (await t.client.evidence(made.id)).filter(({ type }) => type === 'signed');
    expect(signed.map(event => event.signature?.answers)).toEqual([{ note: 'Findme one', news: false }, { note: 'Findme 王', agreed: true }, { from: '2027-02-28' }]);
    expect(signed.map(event => event.signature?.initials)).toEqual(['AS', undefined, 'CS']);
    expect(signed[2]!.signature!.earlierAnswersSha256).toBe(col.shown.earlierAnswersSha256);
    expect(signed[0]!.statement!.text).toContain('what I filled in is correct');

    // Nowhere else: not in lists or other answers, emails, webhooks, logs, or any other table.
    const voided = await t.client.voidRequest(made.id, 'Over');
    for (const where of [await t.client.listRequests(), voided, t.f.mail, t.f.deliveries, t.f.logs]) expect(JSON.stringify(where)).not.toContain('Findme');
    const tables = (await t.admin.query("SELECT table_name AS name FROM information_schema.tables WHERE table_schema='esign' AND table_type='BASE TABLE'")).rows as { name: string }[];
    const holding = async () => {
      const found: string[] = [];
      for (const { name } of tables) if ((await t.admin.query(`SELECT 1 FROM esign.${name} each WHERE each::text LIKE '%Findme%' LIMIT 1`)).rowCount) found.push(name);
      return found;
    };
    expect(tables.length).toBeGreaterThan(10);
    expect(await holding()).toEqual(['evidence']);
    await deleteRecord(t.admin, t.accountId, 'request', made.id, 'Asked for', made.id, new Date().toISOString(), true);
    expect(await holding()).toEqual([]);
  } finally { await t.close(); }
}, 60_000);

it.skipIf(!databaseUrl).each([false, true])('prints everything into the finished files, and erases it with the request (with a signing certificate: %s)', async certified => {
  const root = identity('Example root', { kind: 'authority' }), seal = identity('Example seal', { issuer: root });
  const t = await fixture(certified ? { PDF_SIGNING_CERTIFICATE: pem(seal), PDF_SIGNING_KEY: keyPem(seal) } : {});
  try {
    const made = await t.create();
    for (const [who, filledIn] of [['ann', { answers: { note: 'Findme one\nFindme two', news: true }, initials: 'AS' }], ['bea', { answers: { note: 'Three cats', agreed: true } }], ['col', { answers: { from: '2027-02-28' }, initials: 'CS' }], ['dan', {}]] as const)
      await signFromLink((await t.link(who)).url, undefined, filledIn);
    const done = await until(async () => { const r = await t.client.getRequest(made.id); return r.status === 'completed' ? r : undefined; });
    const [sealed, certificate] = await Promise.all((['sealed', 'certificate'] as const).map(file => t.client.download(made.id, file)));
    const printed = await words(sealed!), listed = await words(certificate!);
    for (const text of ['Findme one', 'Findme two', 'Three cats', '28 February 2027', 'AS', 'CS']) expect(printed).toContain(text);
    for (const text of ['Initials typed: “AS” Filled in for “ann note”, line 1: “Findme one” Line 2: “Findme two”', 'Filled in for “ann news”: ticked', 'Filled in for “bea note”: “Three cats”', 'Filled in for “col from”: “2027-02-28”, printed as “28 February 2027”']) expect(listed).toContain(text);
    expect(done.signers[0]!.answers).toEqual({ note: 'Findme one\nFindme two', news: true });
    // What was read and signed never changes, and still has empty boxes.
    expect(await words(await t.client.download(made.id, 'presented'))).not.toContain('Findme');
    for (const pdf of certified ? [sealed!, certificate!] : []) expect(await opensslAccepts(pdf, root)).toBe(true);
    for (const where of [t.f.mail, t.f.deliveries, t.f.logs]) expect(JSON.stringify(where)).not.toContain('Findme');
    const left = async () => (await t.admin.query("SELECT 1 FROM esign.evidence each WHERE each::text LIKE '%Findme%' UNION ALL SELECT 1 FROM esign.blobs WHERE id LIKE $1", [made.id + '.%'])).rowCount;
    expect(await left()).toBeGreaterThan(1);
    await deleteRecord(t.admin, t.accountId, 'request', made.id, 'Asked for', made.id, new Date().toISOString(), true);
    expect(await left()).toBe(0);
  } finally { await t.close(); }
}, 60_000);

it.skipIf(!databaseUrl)('refuses answers that would take seconds to read, at once and in both calls', async () => {
  const t = await fixture(), keys = Array.from({ length: LIMITS.blanks }, (_, n) => 'k' + n);
  try {
    await t.create({ signers: signers.slice(0, 1), placement: { mode: 'fields', fields: signature.slice(0, 1), inputs: keys.map((key, n) => input('ann', key, 'text', place(20 + n % 5 * 110, 20 + Math.floor(n / 5) * 25, 100))) } });
    const ann = await t.link('ann'), text = 'a' + '\u0300'.repeat(4995) + '\u0327'.repeat(4995), answers = (count: number) => Object.fromEntries(keys.slice(0, count).map(key => [key, text]));
    let start = performance.now();
    expect(await ann.sign({ answers: answers(keys.length) })).toEqual(keys.map(key => 'answers.' + key).sort());
    expect(performance.now() - start).toBeLessThan(1000);
    // No more fit into the body of this call.
    start = performance.now();
    expect(JSON.parse((await ann.call('POST', '/answers', { answers: answers(12) })).text).issues).toHaveLength(12);
    expect(performance.now() - start).toBeLessThan(500);
  } finally { await t.close(); }
}, 60_000);

it.skipIf(!databaseUrl)('no older version can finish a document with answers, and a failed one is still found', async () => {
  const t = await fixture();
  try {
    const made = await t.create({ signers: signers.slice(0, 1), placement: { mode: 'fields', fields: signature.slice(0, 1), inputs: [input('ann', 'note', 'text', place(20, 20))] } }), ann = await t.link('ann');
    await t.f.stop(t.service); await t.f.start(false);
    expect(await ann.sign({ answers: { note: 'x' } })).toBe('signed');
    // Every name that version 0.7.0 knows and asks for.
    const old = await t.f.db.store.system.claimJobs(100, 60, ['invite_signer', 'notify_outcome', 'finalise_request', 'fan_out_event', 'deliver_event']);
    expect(old.filter(({ job }) => job.kind === 'finalise_request')).toEqual([]);
    const [job] = await t.f.db.store.system.claimJobs(1, 60, ['finalise_with_answers']);
    expect(job!.job).toMatchObject({ requestId: made.id });
    await t.f.db.store.system.failClaim(job!.id, job!.attempt, 'failure', null);
    expect((await t.client.getRequest(made.id)).problem).toBe('completion_failed');
    await endFailedCommand(['end-failed', t.accountId, made.id, 'Over'], t.f.db.store, { now: () => new Date() }, realIds, () => {});
    expect((await t.client.getRequest(made.id)).status).toBe('voided');
  } finally { await t.close(); }
}, 60_000);

it.skipIf(!databaseUrl)('leaves requests that ask for nothing exactly as they were', async () => {
  const t = await fixture();
  try {
    await t.create({ signers: signers.slice(0, 1), placement: { mode: 'fields', fields: signature.slice(0, 1), inputs: [] } });
    const ann = await t.link('ann');
    expect([ann.shown.consent.version, ...(['inputs', 'initials', 'otherInputs', 'earlierLines', 'earlierAnswersSha256'] as const).map(name => name in ann.shown)]).toEqual([SIGNER_CONSENT_VERSION, false, false, false, false, false]);
    expect(await ann.sign({ consent: { version: ANSWERS_CONSENT_VERSION, accepted: true } })).toEqual(['consent.version']);
    expect(await ann.sign({ answers: { note: 'x' } })).toEqual(['answers.note']);
    expect(await ann.sign({ initials: 'AS' })).toEqual(['initials']);
    expect(await ann.sign({ earlierAnswersSha256: 'a'.repeat(64) })).toEqual(['earlierAnswersSha256']);
    expect(await ann.sign({})).toBe('signed');
    const [request] = (await t.client.listRequests()).data;
    await until(async () => (await t.client.getRequest(request!.id)).status === 'completed' || undefined);
    const done = await t.client.getRequest(request!.id);
    expect('answers' in done.signers[0]!).toBe(false);
    expect('inputs' in done.placement).toBe(false);
  } finally { await t.close(); }
}, 60_000);
