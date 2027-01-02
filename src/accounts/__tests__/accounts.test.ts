import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { expect, test } from 'vitest';
import { SENDER_CONFIRMATION, type Caller, type SignatureRequest, type StoredRequest } from '../../contract/index.js';
import { batchFixture, origin } from '../../batches/__tests__/fixture.js';
import { runAccountCommand } from '../../cli/accounts.js';
import { createApiKeyService } from '../../keys/index.js';
import { realIds } from '../../lifecycle/index.js';
import { createOfficeSessionService } from '../../office/index.js';
import { deleteRecord } from '../../store/index.js';
import { databaseUrl } from '../../store/__tests__/database.js';
import { createWorker } from '../../worker/index.js';
import { createAccountService } from '../index.js';

const logger = { info() {}, warn() {}, error(label: string, fields?: object) { throw new Error(label + JSON.stringify(fields)); } };
const day = 86_400_000;

/** Two products that call different customers by the same name, and everything that one customer can have. */
async function fixture() {
  const f = await batchFixture(), keys = createApiKeyService({ store: f.store, clock: f.clock, ids: realIds });
  const make = () => createAccountService({ store: f.store, signing: f.signing, batches: f.batches, clock: f.clock, logger, eraseAfterDays: 30 });
  const accounts = make();
  const product = async (name: string): Promise<Caller> => {
    const { id } = await keys.createAccount(name);
    const key = await keys.createKey({ accountId: id, label: name, scopes: ['accounts:manage', 'requests:write', 'requests:read'], expiresAt: null });
    return (await keys.authenticate(key.plaintext))!;
  };
  const one = await product('Product one'), two = await product('Product two');
  const customer = async (of: Caller, reference: string, name: string) => ({ ...await keys.saveCustomer(of, reference, name), caller: (await keys.actFor(of, reference))! });
  const draft = async (caller: Caller, people = 1, send = true): Promise<SignatureRequest> => f.signing.createRequest(caller, { title: 'Agreement', senderName: 'Sender', send, metadata: {}, expiresInDays: 60, placement: { mode: 'signature_page' },
    documentId: (await f.signing.uploadDocument(caller, { filename: 'A.pdf', bytes: await pdf(f) })).id, remindEveryDays: 2,
    signers: Array.from({ length: people }, (_, n) => ({ key: 's' + n, name: 'Ada ' + n, email: `ada${n}@example.com`, order: n + 1 })),
    senderConfirmation: { version: SENDER_CONFIRMATION.version, accepted: true, confirmedBy: 'Sender' } } as never, origin);
  const all = async (account: string): Promise<Record<string, number>> => {
    const counts: Record<string, number> = {};
    for (const table of await tables(f)) counts[table] = (await f.query(`SELECT count(*)::int AS n FROM esign.${table} WHERE account_id=$1`, [account]))[0].n;
    return counts;
  };
  const until = async (account: string) => { let steps = 0; while (await f.store.system.eraseStep(account)) steps++; return steps; };
  const due = (account: string) => f.query("UPDATE esign.closures SET erase_at=now()-interval '1 second' WHERE account_id=$1", [account]);
  return { ...f, keys, accounts, make, one, two, customer, draft, all, until, erasedue: due };
}
type F = Awaited<ReturnType<typeof fixture>>;
type Base = Awaited<ReturnType<typeof batchFixture>>;
const pdf = async (f: Base): Promise<Uint8Array> => (await f.blobs.get(f.accountId, f.document.id))!;
const tables = async (f: Base): Promise<string[]> => (await f.query<{ name: string }>("SELECT table_name AS name FROM information_schema.columns WHERE table_schema='esign' AND column_name='account_id' ORDER BY 1")).map(row => row.name);
const statuses = async (f: F, account: string) => (await f.query<{ status: string }>("SELECT data->'request'->>'status' AS status FROM esign.requests WHERE account_id=$1 ORDER BY id", [account])).map(row => row.status);
const linkOf = (f: F, to: string, page = 'sign') => { const url = new URL(f.mail.findLast(mail => mail.to.email === to)!.text.match(new RegExp(`https://\\S+/${page}/\\S+`))![0]); return [url.pathname.split('/')[2]!, new URLSearchParams(url.hash.slice(1)).get('t')!] as const; };

test.skipIf(!databaseUrl)('a closed account takes nothing new, whoever asks and however late it is saved', async () => {
  const f = await fixture();
  try {
    const { caller, id } = await f.customer(f.one, 'customer-1', 'Lettings North'), open = await f.draft(caller), waiting = await f.draft(caller, 1, false);
    await f.work(['invite_signer']);
    const due = async () => (await f.store.system.listRemindersDue('2099-01-01T00:00:00.000Z', 100)).map(row => row.requestId);
    expect(await due()).toEqual([open.id]);
    await f.store.forAccount(id, tx => tx.insertMember({ id: realIds.next('member'), accountId: id, name: 'M', email: 'm@example.com', role: 'manager', removedAt: null, addedAt: open.createdAt, setup: null } as never));
    expect(await f.accounts.isClosed(id)).toBe(false);
    expect(await f.accounts.close(f.one, 'customer-1', { requests: 'finish' })).toMatchObject({ id, status: 'closed', requests: 'finish', documents: 1, open: 1, finished: 0, eraseAt: null });
    const closed = { code: 'account_closed' };
    await expect(f.signing.uploadDocument(caller, { filename: 'A.pdf', bytes: await pdf(f) })).rejects.toMatchObject(closed);
    await expect(f.signing.sendRequest(caller, waiting.id, origin)).rejects.toMatchObject(closed);
    await expect(f.signing.resendRequest(caller, open.id, origin)).rejects.toMatchObject(closed);
    // The product makes its accounts whenever it needs them. That neither opens this one nor makes a second one.
    await expect(f.keys.saveCustomer(f.one, 'customer-1', 'Lettings North')).rejects.toMatchObject(closed);
    // Every table that starts something, by the database itself.
    const gated = (await f.query<{ name: string }>("SELECT tgrelid::regclass::text AS name FROM pg_trigger WHERE tgname='refuse_closed'")).map(row => row.name.replace('esign.', '')).sort();
    expect(gated).toEqual(['batches', 'customers', 'documents', 'endpoints', 'keys', 'looks', 'members', 'office_sessions', 'passkeys', 'requests', 'sign_in_codes', 'sign_ins', 'template_versions', 'templates']);
    for (const table of gated) {
      const [columns, values] = table === 'template_versions' ? ['account_id,template_id,version,data', "$1,'x',1,'{}'"] : table === 'looks' ? ['account_id', '$1'] : ['account_id,id,data', "$1,'x','{}'"];
      await expect(f.store.forAccount(id, async () => f.query(`INSERT INTO esign.${table}(${columns}) VALUES(${values})`, [id])), table).rejects.toMatchObject(closed);
    }
    expect(await f.store.system.findMembers('m@example.com')).toEqual([]);
    expect(await due()).toEqual([]);
    // Reading still works, and the same reference of another product is somebody else.
    expect((await f.signing.getRequest(caller, open.id)).id).toBe(open.id);
    const other = await f.customer(f.two, 'customer-1', 'Somebody else');
    expect(await f.accounts.isClosed(other.id)).toBe(false);
    expect((await f.draft(other.caller)).status).toBe('in_progress');
    expect(await f.accounts.reopen(f.one, 'customer-1')).toMatchObject({ status: 'open', closedAt: null, cancelled: 0, documents: null, finished: null, open: null, lastSentAt: null, fileLinksUntil: null });
    expect((await f.signing.sendRequest(caller, waiting.id, origin)).status).toBe('in_progress');
  } finally { await f.close(); }
}, 60_000);

test.skipIf(!databaseUrl)('closing waits for what is being saved, and nothing slips in after it', async () => {
  const f = await fixture();
  try {
    const { id } = await f.customer(f.one, 'c', 'Lettings');
    let goOn!: () => void, saved = false;
    let begun!: () => void;
    const held = new Promise<void>(resolve => { goOn = resolve; }), inside = new Promise<void>(resolve => { begun = resolve; });
    const saving = f.store.forAccount(id, async tx => { await tx.insertDocument({ id: realIds.next('document'), accountId: id } as never); begun(); await held; saved = true; });
    await inside;
    const closing = f.accounts.close(f.one, 'c', { requests: 'finish' }).then(() => expect(saved).toBe(true));
    await new Promise(resolve => setTimeout(resolve, 300));
    expect(await f.accounts.isClosed(id)).toBe(false);
    goOn();
    await Promise.all([saving, closing]);
    expect(await f.accounts.isClosed(id)).toBe(true);
  } finally { await f.close(); }
}, 60_000);

test.skipIf(!databaseUrl)('sessions and batches end at once and do not go on when the account is opened again', async () => {
  const f = await fixture();
  try {
    const office = createOfficeSessionService({ store: f.store, clock: f.clock, ids: realIds, baseUrl: 'https://example.com', checkStart: f.signing.checkStart, looks: { dress: async (_id, view) => view as never } });
    const caller: Caller = { ...f.caller, scopes: ['sessions:create'] }, session = async () => new URLSearchParams(new URL((await office.create(caller, { person: { id: 'u', name: 'U' }, role: 'sender', metadata: {} } as never)).url).hash.slice(1)).get('c')!;
    const { token } = await office.start(await session()), unused = await session();
    const batch = await f.run(f.caller, f.rows(3));
    expect(await office.authenticate(token)).not.toBeNull();
    // What is left of a closure does not stop a table in an account that is open again.
    await f.batches.stopAccount(f.accountId);
    expect((await f.batches.view(f.caller, batch.id)).status).toBe('running');
    // Only the row of the closure, as when the service stops right after it.
    await f.store.forAccount(f.accountId, tx => tx.closeAccount('finish', 'operator'));
    expect(await office.authenticate(token)).toBeNull();
    await expect(office.start(unused)).rejects.toMatchObject({ code: 'office_session_ended' });
    await f.work(undefined, 1);
    expect((await f.batches.view(f.caller, batch.id))).toMatchObject({ status: 'stopped', stoppedFor: 'account_closed', counts: { sent: 0 } });
    await expect(f.batches.continue(f.caller, batch.id, { confirmedBy: 'O', evenIfSentBefore: true }, origin)).rejects.toMatchObject({ code: 'account_closed' });
    await f.accounts.forOperator.reopen(f.accountId);
    expect(await office.authenticate(token)).toBeNull();
    await f.work();
    expect((await f.batches.view(f.caller, batch.id)).counts.sent).toBe(0);
  } finally { await f.close(); }
}, 60_000);

test.skipIf(!databaseUrl)('finish lets the next person sign, and cancel ends every link at once and then tells everybody', async () => {
  const f = await fixture();
  try {
    const { caller, id } = await f.customer(f.one, 'c', 'Lettings');
    const two = await f.draft(caller, 2), signed = async (to: string) => {
      const link = linkOf(f, to);
      for await (const _ of (await f.signing.readSigningDocument(...link, origin)).pieces);
      const view = await f.signing.openSigning(...link, origin);
      await f.signing.submitSignature(...link, { documentSha256: view.documentSha256, printedDate: view.printedDate, consent: { version: view.consent.version, accepted: true }, signature: { method: 'typed', typedName: view.signerName } } as never, origin);
    };
    await f.work(['invite_signer']);
    await f.accounts.close(f.one, 'c', { requests: 'finish' });
    await signed('ada0@example.com');
    await f.work(['invite_signer']);
    await signed('ada1@example.com');
    expect((await f.signing.getRequest(caller, two.id)).status).toBe('completing');
    await f.accounts.reopen(f.one, 'c');

    const many = [];
    for (let n = 0; n < 3; n++) many.push(await f.draft(caller));
    await f.work(['invite_signer']);
    const link = linkOf(f, 'ada0@example.com'), before = f.mail.length;
    await f.store.forAccount(id, tx => tx.closeAccount('cancel', f.one.apiKeyId!));
    await expect(f.signing.openSigning(...link, origin)).rejects.toMatchObject({ code: 'link_invalid' });
    // First one cancelled and then a crash: the next round takes the rest.
    await f.signing.cancelForClosure(id, many[0]!.id);
    await f.make().work();
    expect((await statuses(f, id)).sort()).toEqual(['completing', 'voided', 'voided', 'voided']);
    expect((await f.signing.signingOutcome(...link)).requestStatus).toBe('voided');
    expect((await f.signing.listEvidence(caller, many[1]!.id)).at(-1)).toMatchObject({ type: 'voided', apiKeyId: f.one.apiKeyId, reason: 'The account of the sender was closed' });
    await f.work(['notify_outcome']);
    expect(f.mail.length - before).toBe(3);
    // The customer's own webhooks still hear of it while the account is only closed.
    expect((await f.query("SELECT count(*)::int AS n FROM esign.jobs WHERE account_id=$1 AND data->'event'->>'type'='request.voided'", [id]))[0].n).toBe(3);
    // Finish never takes cancel back.
    expect((await f.accounts.close(f.one, 'c', { requests: 'finish' })).requests).toBe('cancel');
  } finally { await f.close(); }
}, 60_000);

test.skipIf(!databaseUrl)('whoever opens an account again at once keeps everything that was not cancelled yet', async () => {
  const f = await fixture();
  try {
    const { caller, id } = await f.customer(f.one, 'c', 'Lettings');
    for (let n = 0; n < 4; n++) await f.draft(caller);
    const voided = async () => (await statuses(f, id)).filter(status => status === 'voided').length;
    for (const again of [null, 'finish'] as const) {
      const before = await voided();
      await f.accounts.close(f.one, 'c', { requests: 'cancel' });
      let calls = 0;
      const signing = { cancelForClosure: async (account: string, request: string) => {
        if (calls++ === 1) { expect((await f.accounts.reopen(f.one, 'c')).cancelled).toBe(1); expect((await f.accounts.find(f.one, 'c')).cancelled).toBeNull(); if (again) await f.accounts.close(f.one, 'c', { requests: again }); }
        await f.signing.cancelForClosure(account, request);
      } };
      await createAccountService({ store: f.store, signing, batches: f.batches, clock: f.clock, logger, eraseAfterDays: 30 }).work();
      expect([calls > 1, await voided() - before]).toEqual([true, 1]);
      await f.accounts.reopen(f.one, 'c');
    }
    // What began after it was opened again is not ended by what was left of the closure, and the next closure is not taken for done.
    const session = (at: string) => f.query("INSERT INTO esign.office_sessions VALUES($1,$2,'{\"endedAt\":null}')", [id, at]), ended = async () => (await f.query("SELECT 1 FROM esign.office_sessions WHERE data->>'endedAt' IS NOT NULL")).length;
    await f.accounts.close(f.one, 'c', { requests: 'cancel' });
    const late = await f.store.forAccount(id, tx => tx.getClosure());
    await f.accounts.reopen(f.one, 'c');
    await session('new');
    const store = { ...f.store, system: { ...f.store.system, listClosures: async () => [{ accountId: id, erase: false }] }, forAccount: (async (account: string, work: (tx: never) => Promise<unknown>) => f.store.forAccount(account, tx => work({ ...tx, getClosure: async () => late } as never))) as typeof f.store.forAccount };
    await createAccountService({ store, signing: f.signing, batches: f.batches, clock: f.clock, logger, eraseAfterDays: 30 }).work();
    expect([await ended(), await voided()]).toEqual([0, 2]);
    await f.store.forAccount(id, tx => tx.closeAccount('cancel', 'operator'));
    await f.store.forAccount(id, tx => tx.settleClosure(late!));
    expect((await f.store.forAccount(id, tx => tx.getClosure()))!.settled).toBe(false);
  } finally { await f.close(); }
}, 60_000);

test.skipIf(!databaseUrl)('many questions about a large closed account count it once and hold up nobody', async () => {
  const f = await fixture();
  try {
    const { caller, id } = await f.customer(f.one, 'c', 'Lettings'), { id: other } = await f.customer(f.one, 'd', 'Sales');
    await f.draft(caller);
    for (const one of ['c', 'd']) await f.accounts.close(f.one, one, { requests: 'finish' });
    let counts = 0, running = 0, most = 0, fails = false;
    const store = { ...f.store, forAccount: ((account: string, work: (tx: never) => Promise<unknown>) => f.store.forAccount(account, tx => work({ ...tx, summariseAccount: async () => {
      counts++; most = Math.max(most, ++running);
      try { await new Promise(resolve => setTimeout(resolve, 300)); if (fails) throw new Error('No connection'); return await tx.summariseAccount(); } finally { running--; }
    } } as never))) as typeof f.store.forAccount };
    const accounts = createAccountService({ store, signing: f.signing, batches: f.batches, clock: f.clock, logger, eraseAfterDays: 30 });
    const answers = await Promise.all([...Array.from({ length: 30 }, () => accounts.find(f.one, 'c')), accounts.find(f.one, 'd')]);
    expect(answers.map(answer => [answer.id, answer.documents])).toEqual([...Array(30).fill([id, 1]), [other, 0]]);
    await accounts.find(f.one, 'c');
    expect([counts, most]).toEqual([2, 1]);
    // Whoever decides about an erase sees what is true now: not a number that was kept, and not one that was being counted before something changed.
    const asked = () => accounts.forOperator.find(id);
    await f.query("UPDATE esign.requests SET data=jsonb_set(data,'{request,status}','\"completed\"') WHERE account_id=$1", [id]);
    expect([(await asked()).finished, (await accounts.find(f.one, 'c')).finished]).toEqual([1, 1]);
    counts = 0;
    const before = asked();
    while (!running) await new Promise(resolve => setTimeout(resolve, 5));
    await Promise.all([before, asked(), asked(), asked()]);
    expect([counts, most]).toEqual([2, 1]);
    counts = 0;
    expect((await accounts.erase(f.one, 'c', { accountId: id, name: 'Lettings', endFileLinks: true })).finished).toBe(1);
    expect(counts).toBe(1);
    // Closed once more it is counted again, and what went wrong is not kept.
    await f.accounts.reopen(f.one, 'c');
    await f.accounts.close(f.one, 'c', { requests: 'finish' });
    fails = true;
    await expect(accounts.find(f.one, 'c')).rejects.toThrow('No connection');
    fails = false;
    expect((await accounts.find(f.one, 'c')).documents).toBe(1);
  } finally { await f.close(); }
}, 60_000);

test.skipIf(!databaseUrl)('the evidence names the one who cancelled, not the one who had closed before', async () => {
  const f = await fixture();
  try {
    const { caller, id } = await f.customer(f.one, 'c', 'Lettings'), sent = await f.draft(caller);
    await f.accounts.close(f.one, 'c', { requests: 'finish' });
    await f.accounts.forOperator.close(id, { requests: 'cancel' });
    await f.accounts.work();
    expect((await f.signing.listEvidence(caller, sent.id)).at(-1)).toMatchObject({ type: 'voided', apiKeyId: null });
  } finally { await f.close(); }
}, 60_000);

test.skipIf(!databaseUrl)('an erase needs a closed account, its id, its name, its own product and time', async () => {
  const f = await fixture();
  try {
    const mine = await f.customer(f.one, 'c', 'Lettings'), other = await f.customer(f.two, 'c', 'Lettings'), { caller, id } = mine, input = { accountId: id, name: 'Lettings', endFileLinks: false };
    await expect(f.accounts.erase(f.one, 'c', input)).rejects.toMatchObject({ code: 'invalid_state' });
    for (const call of [() => f.accounts.find(f.two, id), () => f.accounts.find(f.two, 'd'), () => f.accounts.close(f.two, id, { requests: 'cancel' }), () => f.accounts.reopen(f.two, 'd')]) await expect(call()).rejects.toMatchObject({ code: 'account_unknown' });
    await expect(f.accounts.find(caller, 'c')).rejects.toMatchObject({ code: 'insufficient_scope' });
    const sent = await f.draft(caller);
    await f.accounts.close(f.one, 'c', { requests: 'finish' });
    await expect(f.accounts.erase(f.two, 'c', input)).rejects.toMatchObject({ code: 'invalid_request' });
    await expect(f.accounts.erase(f.one, 'c', { ...input, accountId: other.id })).rejects.toMatchObject({ code: 'invalid_request' });
    await expect(f.accounts.erase(f.one, 'c', { ...input, name: 'lettings' })).rejects.toMatchObject({ code: 'invalid_request' });
    await expect(f.accounts.erase(f.one, 'c', input)).rejects.toMatchObject({ code: 'invalid_state', issues: [{ path: 'requests' }] });
    await f.accounts.close(f.one, 'c', { requests: 'cancel' });
    await f.accounts.work();
    // Signers were promised the links of a finished one for longer than the 30 days.
    const until = new Date(Date.now() + 80 * day).toISOString();
    await f.query("UPDATE esign.requests SET data=jsonb_set(jsonb_set(data,'{request,status}','\"completed\"'),'{signerSecrets,0,filesTokenExpiresAt}',to_jsonb($2::text)) WHERE id=$1", [sent.id, until]);
    expect(await f.accounts.erase(f.one, 'c', input)).toMatchObject({ eraseAt: until, fileLinksUntil: until, finished: 1 });
    const sooner = (await f.accounts.erase(f.one, 'c', { ...input, endFileLinks: true })).eraseAt!;
    expect(Math.round((Date.parse(sooner) - Date.now()) / day)).toBe(30);
    // Asked every day, it still comes.
    expect((await f.accounts.erase(f.one, 'c', input)).eraseAt).toBe(sooner);
    expect(await f.store.system.eraseStep(id)).toBe(false);
    // Whatever the service asks for, the database never lets a key have less than a week.
    await f.accounts.reopen(f.one, 'c'); await f.accounts.close(f.one, 'c', { requests: 'finish' });
    await f.store.forAccount(id, tx => tx.planErase({ name: 'Lettings', by: f.one.apiKeyId!, days: 0, endFileLinks: true }));
    expect(Date.parse((await f.accounts.find(f.one, 'c')).eraseAt!)).toBeGreaterThan(Date.now() + 6.9 * day);
    await f.accounts.reopen(f.one, 'c');
    await f.erasedue(id);
    expect(await f.store.system.eraseStep(id)).toBe(false);
    // A product itself can go neither way.
    await expect(f.accounts.forOperator.close(f.one.accountId, { requests: 'finish' })).rejects.toMatchObject({ code: 'invalid_state' });
    await f.query("INSERT INTO esign.closures(account_id,closed_at,closed_by,requests,erase_at) VALUES($1,now(),'operator','finish',now()-interval '1 day')", [f.one.accountId]);
    expect(await f.store.system.eraseStep(f.one.accountId)).toBe(false);
    expect((await f.all(f.one.accountId)).customers).toBe(1);
  } finally { await f.close(); }
}, 60_000);

/** Something in every table that belongs to an account, so that one that is added later and forgotten is noticed. */
async function fill(f: F, caller: Caller, id: string) {
  await f.draft(caller); await f.work(['invite_signer', 'fan_out_event']);
  const data = JSON.stringify({ id: 'x', accountId: id }), past = '2020-01-01T00:00:00Z', uuid = () => randomUUID();
  for (const table of ['keys', 'endpoints', 'office_sessions', 'templates', 'members', 'sign_in_codes', 'sign_ins', 'passkeys', 'batches', 'idempotency']) await f.query(`INSERT INTO esign.${table}(account_id,id,data) VALUES($1,$2,$3)`, [id, 'x', JSON.stringify({ id: 'x', accountId: id, keyHash: uuid(), codeHash: uuid(), tokenHash: uuid(), credentialId: uuid(), email: uuid() })]);
  await f.query("INSERT INTO esign.template_versions VALUES($1,'x',1,$2)", [id, data]);
  await f.query("INSERT INTO esign.batch_rows(account_id,batch_id,row,changed_at) VALUES($1,'x',1,$2)", [id, past]);
  await f.query("INSERT INTO esign.member_changes(account_id,id,data) VALUES($1,'x',$2)", [id, data]);
  await f.query("INSERT INTO esign.looks(account_id,accent_color) VALUES($1,'#174a80')", [id]);
  await f.query("INSERT INTO esign.deletions VALUES($1,'request','x',now(),'Asked by Ada')", [id]);
  await f.query("INSERT INTO esign.jobs(account_id,id,data,due,failed) VALUES($1,$2,'{\"kind\":\"notify_outcome\"}',now(),true),($1,$3,'{\"kind\":\"deliver_event\"}',now(),false)", [id, uuid(), uuid()]);
  await f.query('INSERT INTO esign.email_allowances VALUES($1,current_date,$2,1) ON CONFLICT DO NOTHING', [id, 'x']);
}

test.skipIf(!databaseUrl)('an erase takes everything of one account and nothing of another, also when it stops after any step', async () => {
  const f = await fixture();
  try {
    const counts: number[] = [];
    for (const crash of [false, true]) {
      const gone = await f.customer(f.one, 'ada@example.com', 'Lettings Ada'), stays = await f.customer(f.one, 'stays' + crash, 'Lettings Ada'), foreign = await f.customer(f.two, 'ada@example.com' , 'Lettings Ada');
      if (!crash) { await fill(f, stays.caller, stays.id); await fill(f, foreign.caller, foreign.id); }
      await fill(f, gone.caller, gone.id);
      const before = await f.all(gone.id), others = [await f.all(stays.id), await f.all(foreign.id)];
      const left = ['customers', 'closures'], full = Object.keys(before).filter(table => !left.includes(table));
      for (const table of full) expect(before[table], table + ' is empty. Fill it here, and erase it in closures.ts').toBeGreaterThan(0);
      const { request } = (await f.query<{ request: string }>('SELECT id AS request FROM esign.requests WHERE account_id=$1', [gone.id]))[0]!;
      await f.query("INSERT INTO esign.rate_limits VALUES($1,now(),1),($2,now(),1)", ['link-pair:2001:db8::1:' + request, 'link-pair:2001:db8::1:req_other' + crash]);
      await f.accounts.close(f.one, 'ada@example.com', { requests: 'cancel' });
      await f.accounts.work();
      await f.accounts.erase(f.one, 'ada@example.com', { accountId: gone.id, name: 'Lettings Ada', endFileLinks: true });
      await f.erasedue(gone.id);
      if (!crash) counts.push(await f.until(gone.id));
      else for (let steps = 0, more = true; more; steps++) {
        // The step is done and lost again, as when the process or the database dies before the end of it.
        await f.query('BEGIN'); await f.query('SELECT esign.erase_step($1)', [gone.id]); await f.query('ROLLBACK');
        more = await f.store.system.eraseStep(gone.id);
        if (!more) { counts.push(steps); break; }
        const now = await f.accounts.find(f.one, gone.id);
        expect(['erasing', 'erased']).toContain(now.status);
        if (now.status === 'erasing') {
          await expect(f.accounts.reopen(f.one, 'ada@example.com')).rejects.toMatchObject({ code: 'invalid_state' });
          await expect(f.keys.saveCustomer(f.one, 'ada@example.com', 'Again')).rejects.toMatchObject({ code: 'account_closed' });
          expect(await f.store.system.findAccountForRequest(request)).toBeNull();
          expect((await f.query('SELECT count(*)::int AS n FROM esign.jobs WHERE account_id=$1 AND NOT failed', [gone.id]))[0].n * Number(steps > 0)).toBe(0);
        }
      }
      expect(Object.entries(await f.all(gone.id)).filter(([, count]) => count)).toEqual([['closures', 1]]);
      expect([await f.all(stays.id), await f.all(foreign.id)]).toEqual(others);
      expect((await f.query("SELECT id FROM esign.rate_limits WHERE starts_with(id,'link-pair:') AND id LIKE '%'||$1", [request]))).toEqual([]);
      expect((await f.query('SELECT 1 FROM esign.rate_limits WHERE id=$1', ['link-pair:2001:db8::1:req_other' + crash]))).toHaveLength(1);
      // What stays says nothing about a person. A new column has to be added here too.
      const time = expect.any(Date);
      expect(await f.query('SELECT * FROM esign.closures WHERE account_id=$1', [gone.id])).toEqual([{ account_id: gone.id, product_id: f.one.accountId, closed_at: time, closed_by: f.one.apiKeyId, requests: 'cancel', settled: true,
        erase_at: time, erase_asked_by: f.one.apiKeyId, erase_started: time, cancelled: 1, documents: 1, erased_at: time, held: null }]);
      const after = await f.accounts.find(f.one, gone.id);
      expect(after).toMatchObject({ id: gone.id, reference: null, name: null, status: 'erased', documents: 1, finished: null });
      await expect(f.accounts.find(f.two, gone.id)).rejects.toMatchObject({ code: 'account_unknown' });
      await expect(f.accounts.find(f.one, 'ada@example.com')).rejects.toMatchObject({ code: 'account_unknown' });
      expect(await f.work(['invite_signer', 'notify_outcome', 'fan_out_event', 'deliver_event'].filter(Boolean) as never)).toBeGreaterThanOrEqual(0);
      expect(await f.store.system.eraseStep(gone.id)).toBe(false);
    }
    expect(counts[0]).toBe(counts[1]);
    // The reference is free again, for a new and empty account.
    const again = await f.customer(f.one, 'ada@example.com', 'Somebody new');
    expect((await f.all(again.id)).requests).toBe(0);
  } finally { await f.close(); }
}, 120_000);

test.skipIf(!databaseUrl)('an erase waits for an email that is on its way, and nothing goes out after it began', async () => {
  const f = await fixture();
  try {
    const { caller, id } = await f.customer(f.one, 'c', 'Lettings');
    await f.draft(caller);
    await f.accounts.close(f.one, 'c', { requests: 'cancel' }); await f.accounts.work();
    await f.query('INSERT INTO esign.jobs(account_id,id,data,due) VALUES($1,$2,$3,now())', [id, 'sending', JSON.stringify({ kind: 'deliver_event', accountId: id })]);
    const [claimed] = await f.store.system.claimJobs(1, 60, ['deliver_event']);
    expect(claimed!.id).toBe('sending');
    await f.store.forAccount(id, tx => tx.planErase({ name: 'Lettings', by: 'operator', days: 0, endFileLinks: false }));
    // Right after the beginning, before the step that empties the queue. Also for an operator who tries again what had failed.
    for (const kind of ['fan_out_event', 'deliver_event', 'notify_outcome']) await f.query('INSERT INTO esign.jobs(account_id,id,data,due,failed) VALUES($1,$2,$3,now(),$4)', [id, 'late-' + kind, JSON.stringify({ kind, accountId: id }), kind === 'notify_outcome']);
    expect(await f.store.system.eraseStep(id)).toBe(true);
    await f.store.system.retryFailedJobs();
    const nothing = async () => expect(await f.store.system.claimJobs(10, 60)).toEqual([]);
    await nothing();
    expect(await f.store.system.eraseStep(id)).toBe(false);
    expect((await f.all(id)).requests).toBe(1);
    await f.store.system.failClaim('sending', claimed!.attempt, '{}', 0);
    await nothing();
    const mails = f.mail.length;
    expect(await f.store.system.eraseStep(id)).toBe(true);
    expect(await f.work(['deliver_event', 'invite_signer', 'notify_outcome'])).toBe(0);
    await f.accounts.work();
    expect([(await f.accounts.find(f.one, id)).status, f.mail.length]).toEqual(['erased', mails]);
  } finally { await f.close(); }
}, 60_000);

test.skipIf(!databaseUrl)('nobody hears of an account that was erased before a restore, also when its requests come to their end', async () => {
  const f = await fixture();
  try {
    const gone = await f.customer(f.one, 'c', 'Lettings'), stays = await f.customer(f.one, 'd', 'Lettings'), requests = [await f.draft(gone.caller), await f.draft(stays.caller)];
    await f.work(['invite_signer']);
    await f.accounts.close(f.one, 'c', { requests: 'finish' });
    await f.query("UPDATE esign.closures SET held='erased',settled=true");
    await f.query("UPDATE esign.requests SET data=jsonb_set(data,'{request,expiresAt}','\"2026-01-01T00:00:00.000Z\"')");
    const mails = f.mail.length;
    expect(await f.signing.expireDue(10)).toBe(1);
    await f.work(['notify_outcome']);
    expect([f.mail.length - mails, await statuses(f, gone.id), await statuses(f, stays.id)]).toEqual([1, ['in_progress'], ['expired']]);
    await expect(f.signing.openSigning(requests[0]!.id, 'x'.repeat(43), origin)).rejects.toMatchObject({ code: 'link_invalid' });
  } finally { await f.close(); }
}, 60_000);

test.skipIf(!databaseUrl)('the last step of an erase waits for whoever began before the account was closed, and takes what they left', async () => {
  const f = await fixture(), late = new pg.Client({ connectionString: f.db.adminUrl });
  try {
    const { caller, id } = await f.customer(f.one, 'c', 'Lettings');
    await f.signing.uploadDocument(caller, { filename: 'A.pdf', bytes: await pdf(f) });
    await f.accounts.close(f.one, 'c', { requests: 'cancel' });
    await f.store.forAccount(id, tx => tx.planErase({ name: 'Lettings', by: 'operator', days: 0, endFileLinks: false }));
    await late.connect();
    // As the service does it in everything that it begins.
    await late.query("BEGIN; SELECT pg_advisory_xact_lock_shared(hashtextextended('esign.account:" + id + "',0))");
    await late.query("INSERT INTO esign.idempotency(account_id,id,data) VALUES($1,'late','{}')", [id]);
    let over = false;
    const erasing = f.until(id).then(() => { over = true; });
    await new Promise(resolve => setTimeout(resolve, 800));
    expect(over).toBe(false);
    await late.query('COMMIT');
    await erasing;
    expect(Object.entries(await f.all(id)).filter(([, count]) => count)).toEqual([['closures', 1]]);
  } finally { await late.end(); await f.close(); }
}, 60_000);

test.skipIf(!databaseUrl)('a new name is for everything new, and what was sent keeps the old one', async () => {
  const f = await fixture();
  try {
    const { caller, id } = await f.customer(f.one, 'c', 'Old name'), sent = await f.draft(caller), draft = await f.draft(caller, 1, false);
    await f.keys.saveCustomer(f.one, 'c', 'New name');
    await f.signing.sendRequest(caller, draft.id, origin);
    const nameOf = async (request: string) => (await f.store.forAccount(id, tx => tx.getRequest(request)) as StoredRequest).accountName;
    expect([await nameOf(sent.id), await nameOf(draft.id), (await f.accounts.find(f.one, 'c')).name]).toEqual(['Old name', 'New name', 'New name']);
  } finally { await f.close(); }
}, 60_000);

test.skipIf(!databaseUrl)('the operator sees what will go before the name is asked, and can do it at once', async () => {
  const f = await fixture();
  try {
    const { caller, id } = await f.customer(f.one, 'c', 'Lettings'), lines: string[] = [];
    await f.draft(caller);
    const run = (args: string[], answer = 'Lettings') => runAccountCommand(args, { store: f.store, adminUrl: f.db.adminUrl, clock: f.clock, eraseAfterDays: 30, pause: 10, write: line => lines.push(line), ask: async () => { lines.push('ASKED'); return answer; } });
    await expect(run(['erase-account', id, '0'])).rejects.toThrow('Close the account first');
    await run(['close-account', id, 'cancel']);
    await expect(run(['erase-account', id, '0'])).rejects.toThrow('still out for signing');
    await f.accounts.work();
    lines.length = 0;
    await f.query('UPDATE esign.jobs SET due=now()');
    const waits = (job: string) => f.store.forAccount(id, async () => f.query('INSERT INTO esign.jobs(account_id,id,data,due) VALUES($1,$2,$3,now())', [id, job, JSON.stringify({ kind: 'notify_outcome', accountId: id })]));
    await waits('told');
    await expect(runAccountCommand(['erase-account', id, '0', '--end-file-links'], { store: f.store, adminUrl: f.db.adminUrl, clock: f.clock, eraseAfterDays: 30, write: line => lines.push(line), ask: async () => { lines.push('ASKED'); await waits('later'); return 'Lettings'; } })).rejects.toThrow('More emails');
    expect((await f.accounts.forOperator.find(id)).status).toBe('closed');
    const told = lines.findIndex(line => line.includes('about the end of a document did not go out yet'));
    expect([told >= 0, told < lines.indexOf('ASKED')]).toEqual([true, true]);
    lines.length = 0;
    await expect(run(['erase-account', id, '0'], 'Other')).rejects.toThrow('not the name');
    expect(lines.findIndex(line => line.includes('Documents that were sent: 1'))).toBeLessThan(lines.indexOf('ASKED'));
    await run(['erase-account', id]);
    expect(lines.at(-1)).toMatch(/^It will be erased .* Until then reopen-account takes it back\.$/);
    await run(['erase-account', id, '0']);
    expect(lines.at(-1)).toBe('The account was erased.');
    // Opened again by its product at the last moment.
    const called = await f.customer(f.one, 'called', 'Called back');
    await run(['close-account', called.id, 'finish']);
    const before = { ...f.store, system: { ...f.store.system, eraseStep: async (account: string) => { await f.accounts.reopen(f.one, 'called'); return f.store.system.eraseStep(account); } } };
    await expect(runAccountCommand(['erase-account', called.id, '0'], { store: before, adminUrl: f.db.adminUrl, clock: f.clock, eraseAfterDays: 30, pause: 10, write() {}, ask: async () => 'Called back' })).rejects.toThrow('called back');
    expect((await f.accounts.find(f.one, 'called')).status).toBe('open');
    // One that came back with a backup: still open, and somebody still has something to sign. Nobody hears of it.
    const back = await f.customer(f.one, 'back', 'Came back');
    await f.draft(back.caller);
    // Only while nothing goes out. Also when the sending is released between the question and the answer.
    lines.length = 0;
    await expect(run(['erase-account', back.id, '--again'], 'Came back')).rejects.toThrow(`close-account ${back.id} cancel`);
    expect(lines).not.toContain('ASKED');
    const hold = async () => { await f.store.system.beginService(true); await f.query("UPDATE esign.schema_version SET held_since=held_since-interval '31 seconds'"); };
    await hold();
    await expect(runAccountCommand(['erase-account', back.id, '--again'], { store: f.store, adminUrl: f.db.adminUrl, clock: f.clock, eraseAfterDays: 30, pause: 10, write() {}, ask: async () => { await f.store.system.beginService(false); return 'Came back'; } })).rejects.toThrow('only after a restore');
    expect((await f.accounts.find(f.one, 'back')).status).toBe('open');
    // A second instance was started without sending, and the first one still sends. It says so before the half minute is over.
    await f.store.system.beginService(true);
    lines.length = 0;
    const asked = run(['erase-account', back.id, '--again'], 'Came back');
    const worker = createWorker({ system: f.store.system, signing: f.signing as never, accounts: f.accounts, webhooks: {} as never, clock: f.clock, logger: { info() {}, warn() {}, error() {} }, retryDelaySeconds: () => 60 });
    setTimeout(() => worker.start(), 300);
    try { await expect(asked).rejects.toThrow('only after a restore'); } finally { await worker.stop(); }
    expect([lines.filter(line => line.startsWith('Making sure')).length, lines.includes('ASKED')]).toEqual([1, false]);
    await hold();
    await expect(run(['erase-account', back.id, '--again'], 'Wrong')).rejects.toThrow('not the name');
    expect((await f.accounts.find(f.one, 'back')).status).toBe('open');
    const mails = f.mail.length;
    await run(['erase-account', back.id, '--again'], 'Came back');
    expect([(await f.accounts.find(f.one, back.id)).status, await f.work(['invite_signer', 'notify_outcome']), f.mail.length]).toEqual(['erased', 0, mails]);
    await f.customer(f.two, 'c', 'Lettings');
    await expect(run(['erase-account', f.two.accountId, '--again'], 'Product two')).rejects.toThrow('customers of its own');
    expect(await f.accounts.isClosed(f.two.accountId)).toBe(false);
    lines.length = 0;
    await run(['closed-accounts']);
    expect(lines[0]).toMatch(new RegExp(`^${id}  erased .*closed .* by operator  erase asked by operator  1 documents$`));
    await expect(run(['account', realIds.next('account')])).rejects.toThrow('There is no account');
    for (const args of [['close-account', id], ['close-account', id, 'maybe'], ['erase-account', id, '-1'], ['erase-account', id, '400'], ['closed-accounts', id], ['account', 'x'], ['erase-account', id, '5', '--again']]) await expect(run(args)).rejects.toThrow('Usage');
  } finally { await f.close(); }
}, 60_000);

test.skipIf(!databaseUrl)('a template goes with its versions and PDFs, except what a document still needs', async () => {
  const f = await fixture();
  try {
    const erase = (id: string) => deleteRecord(f.admin, f.accountId, 'template', id, 'Asked for', id, f.now().toISOString()), had = (id: string) => f.query('SELECT 1 FROM esign.documents WHERE id=$1', [id]);
    const batch = await f.run(f.caller, f.rows(2));
    await expect(erase(f.template.id)).rejects.toMatchObject({ code: 'invalid_state', issues: [{ path: 'template' }] });
    await f.batches.stop(f.caller, batch.id, origin);
    await expect(erase(f.template.id)).rejects.toMatchObject({ code: 'invalid_state' });
    await f.batches.continue(f.caller, batch.id, { confirmedBy: 'O', evenIfSentBefore: true }, origin);
    await f.work();
    const made = (await f.query<{ id: string }>('SELECT id FROM esign.requests'))[0]!.id;
    // Filled-in documents have PDFs of their own, so the one of the template goes.
    expect(await erase(f.template.id)).toBe(0);
    expect(await had(f.document.id)).toEqual([]);
    expect(await f.query('SELECT 1 FROM esign.blobs WHERE starts_with(id,$1)', [f.document.id])).toEqual([]);
    expect((await f.signing.getRequest(f.caller, made)).status).toBe('in_progress');
    expect((await f.signing.readFile(f.caller, made, 'presented')).size).toBeGreaterThan(0);
    await expect(erase(f.template.id)).rejects.toMatchObject({ code: 'not_found' });

    const { caller, id } = await f.customer(f.one, 'c', 'Lettings'), document = await f.signing.uploadDocument(caller, { filename: 'A.pdf', bytes: Buffer.from(await PDF()) });
    const input = { documentId: document.id, name: 'Plain', title: 'T', roles: [{ key: 'a', label: 'A', order: 1 }], placement: { mode: 'signature_page' }, expiresInDays: 10, remindEveryDays: null, message: '' } as never;
    const plain = await f.templates.create(caller, input);
    await f.signing.createRequestFromTemplate(caller, { template: { id: plain.id }, people: [{ role: 'a', name: 'Ada', email: 'a@example.com' }], senderName: 'S', send: true, metadata: {}, senderConfirmation: { version: SENDER_CONFIRMATION.version, accepted: true, confirmedBy: 'S' } } as never, origin);
    expect(await deleteRecord(f.admin, id, 'template', plain.id, 'Asked for', plain.id, f.now().toISOString())).toBe(1);
    expect(await had(document.id)).toHaveLength(1);
    expect((await f.all(id)).template_versions).toBe(0);
  } finally { await f.close(); }
}, 60_000);
const PDF = async () => { const { PDFDocument } = await import('pdf-lib'), made = await PDFDocument.create(); made.addPage([595, 842]); return made.save(); };
