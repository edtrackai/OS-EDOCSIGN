import { expect, test } from 'vitest';
import { SENDER_CONFIRMATION_MANY } from '../../contract/index.js';
import { realIds } from '../../lifecycle/index.js';
import { madeLanguages } from '../../languages/__tests__/made.js';
import { databaseUrl } from '../../store/__tests__/database.js';
import { batchFixture, origin } from './fixture.js';

const DAY = 86_400_000;
/** Holds one step until the test lets it go on. */
function holder(at: string) {
  let arrived!: () => void, release!: () => void, on = false;
  const here = new Promise<void>(resolve => { arrived = resolve; }), go = new Promise<void>(resolve => { release = resolve; });
  return { here, release: () => release(), arm: () => { on = true; }, gate: async (step: string) => { if (on && step === at) { on = false; arrived(); await go; } } };
}

test.skipIf(!databaseUrl)('each row becomes one ordinary document, in the name of whoever confirmed the batch', async () => {
  const f = await batchFixture();
  try {
    const olga = f.person('olga'), { batch, days, sentBefore } = await f.prepare(olga, f.rows(3));
    expect([batch.state, days, sentBefore, await f.chains(batch.id)]).toEqual(['checked', [{ rows: 3, emails: 6 }], [], 0]);
    await expect(f.batches.confirm(olga, batch.id, { contentSha256: 'another', confirmedBy: 'Olga Office' }, origin)).rejects.toMatchObject({ code: 'invalid_state' });
    const confirm = () => f.batches.confirm(olga, batch.id, { contentSha256: batch.contentSha256, confirmedBy: 'Olga Office' }, origin);
    // Pressed twice at the same moment, and once more later.
    const answers = await Promise.all([confirm(), confirm()]);
    expect(answers.map(({ state, round }) => [state, round])).toEqual([['running', 1], ['running', 1]]);
    expect(await f.chains(batch.id)).toBe(1);
    // Nothing that happens to the template after the confirmation changes the batch.
    await f.templates.setArchived(f.caller, f.template.id, true);
    f.advance(60_000);
    expect(await f.work()).toBe(3);
    expect(await f.made(batch.id)).toEqual([1, 2, 3]);
    expect((await confirm()).state).toBe('finished');
    const ids = (await f.query("SELECT id FROM esign.requests ORDER BY data->'batch'->'row'")).map(({ id }) => id);
    for (const [index, id] of ids.entries()) {
      const request = await f.signing.getRequest(olga, id), events = await f.signing.listEvidence(olga, id);
      expect(request).toMatchObject({ status: 'in_progress', title: 'Yearly letter', senderName: 'Example Lettings', signers: [{ name: `Tenant ${index + 1}` }, { name: 'Landlord' }], template: { version: 1, values: { rent: `${901 + index}.00` } } });
      expect(events.map(({ type }) => type)).toEqual(['created', 'sent']);
      for (const event of events) expect(event).toMatchObject({ apiKeyId: f.caller.apiKeyId, person: { id: 'olga', name: 'olga Person' }, ...origin, occurredAt: f.now().toISOString(), batch: { id: batch.id, row: index + 1, rows: 3 } });
      expect(events[0]!.statement).toEqual({ version: SENDER_CONFIRMATION_MANY.version, text: SENDER_CONFIRMATION_MANY.statement, agreedBy: 'Olga Office' });
      expect((await f.signing.getOfficeRequest(olga, id)).mine).toBe(true);
    }
    // No names, addresses and texts stay with the batch.
    expect(await f.query('SELECT DISTINCT data,state FROM esign.batch_rows')).toEqual([{ data: null, state: 'sent' }]);
    await f.work(['invite_signer']);
    expect(f.mail.map(message => message.to.email)).toEqual(['tenant1@example.com', 'tenant2@example.com', 'tenant3@example.com']);
    const { batch: done, counts } = await f.batches.get(olga, batch.id);
    expect([counts, done.history.map(({ action }) => action), done.endedAt]).toEqual([{ waiting: 0, sent: 3, failed: 0 }, ['confirmed', 'finished'], f.now().toISOString()]);
    // The same people with the same texts again is only pointed out.
    await f.templates.setArchived(f.caller, f.template.id, false);
    expect((await f.prepare(olga, [f.row(9), f.row(2)])).sentBefore).toEqual([{ row: 2, at: f.now().toISOString() }]);
    // A sender learns nothing about a colleague. A manager and the software see everything of the account.
    expect((await f.prepare(f.person('sam'), [f.row(2)])).sentBefore).toEqual([]);
    for (const by of [f.person('max', 'manager'), f.caller]) expect((await f.prepare(by, [f.row(2)])).sentBefore).toHaveLength(1);
    f.advance(31 * DAY);
    expect((await f.prepare(olga, [f.row(2)])).sentBefore).toEqual([]);
    expect(f.errors).toEqual([]);
  } finally { await f.close(); }
}, 60_000);

test.skipIf(!databaseUrl)('a table with a mistake is not stored, and a template without blanks needs no new PDF', async () => {
  const f = await batchFixture({ blanks: false });
  try {
    const bad = await f.batches.prepare(f.caller, { template: { id: f.template.id }, senderName: 'Sender', rows: [f.row(1), { ...f.row(2), people: [] }] });
    expect(bad).toMatchObject({ batch: null, wrong: [1] });
    expect(await f.query('SELECT 1 FROM esign.batches')).toEqual([]);
    const batch = await f.run(f.caller, f.rows(2));
    await f.work();
    expect(await f.made(batch.id)).toEqual([1, 2]);
    expect(await f.query('SELECT count(*)::int AS n FROM esign.documents')).toEqual([{ n: 1 }]);
    await f.templates.setArchived(f.caller, f.template.id, true);
    await expect(f.prepare(f.caller, f.rows(3))).rejects.toMatchObject({ code: 'template_archived' });
  } finally { await f.close(); }
}, 60_000);

test.skipIf(!databaseUrl)('a sender reaches only their own batch, and only who prepared it can confirm it or let it go on', async () => {
  const f = await batchFixture();
  try {
    const olga = f.person('olga'), sam = f.person('sam'), boss = f.person('boss', 'manager'), other = { ...f.caller, accountId: realIds.next('account') };
    await f.store.system.insertAccount({ id: other.accountId, name: 'Other', createdAt: f.now().toISOString() });
    const { batch } = await f.prepare(olga, f.rows(2)), confirmation = { contentSha256: batch.contentSha256, confirmedBy: 'X' };
    for (const by of [sam, other, { ...other, person: olga.person! }]) {
      for (const call of [() => f.batches.get(by, batch.id), () => f.batches.stop(by, batch.id, origin), () => f.batches.confirm(by, batch.id, confirmation, origin), () => f.batches.continue(by, batch.id, confirmation, origin)])
        await expect(call()).rejects.toMatchObject({ code: 'not_found' });
    }
    for (const by of [boss, f.caller]) await expect(f.batches.confirm(by, batch.id, confirmation, origin)).rejects.toMatchObject({ code: 'not_found' });
    await f.batches.confirm(olga, batch.id, confirmation, origin);
    const stopped = await f.batches.stop(boss, batch.id, origin);
    expect([stopped.state, stopped.history.at(-1)]).toEqual(['stopped', { action: 'stopped', at: f.now().toISOString(), apiKeyId: f.caller.apiKeyId, person: boss.person }]);
    await expect(f.batches.continue(boss, batch.id, confirmation, origin)).rejects.toMatchObject({ code: 'not_found' });
    expect(await f.work()).toBe(1);
    expect(await f.made(batch.id)).toEqual([]);
  } finally { await f.close(); }
}, 60_000);

test.skipIf(!databaseUrl)('stopping counts at once, also while a PDF is being made, and work from before never goes on by itself', async () => {
  const hold = holder('planned'), f = await batchFixture({ gate: hold.gate });
  try {
    const batch = await f.run(f.caller, f.rows(4));
    await f.work(['send_batch_row'], 1);
    hold.arm();
    const making = f.worker.tick(['send_batch_row']);
    await hold.here;
    // It does not wait for the PDF.
    await f.batches.stop(f.caller, batch.id, origin);
    await f.batches.continue(f.caller, batch.id, { confirmedBy: 'Olga Office' }, origin);
    hold.release();
    await making;
    // The row still waits, but this work belongs to the time before the stop.
    expect(await f.made(batch.id)).toEqual([1]);
    expect(await f.chains(batch.id)).toBe(1);
    await f.work();
    expect(await f.made(batch.id)).toEqual([1, 2, 3, 4]);
    expect(await f.batches.continue(f.caller, batch.id, { confirmedBy: 'X' }, origin).catch(error => error.code)).toBe('invalid_state');
    expect(f.errors).toEqual([]);
  } finally { await f.close(); }
}, 60_000);

test.skipIf(!databaseUrl)('an answer to "stop" is the end, whatever was being saved', async () => {
  const hold = holder('saved'), f = await batchFixture({ gate: hold.gate });
  try {
    const batch = await f.run(f.caller, f.rows(3));
    hold.arm();
    const making = f.worker.tick(['send_batch_row']);
    await hold.here;
    let answered = false;
    const stopping = f.batches.stop(f.caller, batch.id, origin).then(() => { answered = true; });
    await new Promise(resolve => setTimeout(resolve, 300));
    // The first document is not saved yet, so there is no answer yet.
    expect([answered, await f.made(batch.id)]).toEqual([false, []]);
    hold.release();
    await Promise.all([making, stopping]);
    expect(await f.made(batch.id)).toEqual([1]);
    await f.work();
    expect(await f.made(batch.id)).toEqual([1]);
  } finally { await f.close(); }
}, 60_000);

test.skipIf(!databaseUrl)('two workers with the same row make one document', async () => {
  const f = await batchFixture();
  try {
    const batch = await f.run(f.caller, f.rows(3)), job = (await f.query('SELECT data FROM esign.jobs'))[0].data;
    // The same work twice at the same moment, as after a lease that ran out.
    await Promise.all([f.batches.runRow(job), f.batches.runRow(job)]);
    expect([await f.made(batch.id), await f.chains(batch.id)]).toEqual([[1], 2]);
    // And once more when it was finished long ago.
    await f.batches.runRow(job);
    expect(await f.chains(batch.id)).toBe(2);
    await f.work();
    expect(await f.made(batch.id)).toEqual([1, 2, 3]);
    expect(f.errors).toEqual([]);
  } finally { await f.close(); }
}, 60_000);

test.skipIf(!databaseUrl)('a batch stops when the key or the person behind it may not send any more', async () => {
  let planned = 0;
  const f = await batchFixture({ gate: async step => { if (step === 'planned') planned++; } });
  try {
    const product = realIds.next('account');
    await f.store.system.insertAccount({ id: product, name: 'Product', createdAt: f.now().toISOString() });
    const revoke = (owner: string, id: string) => f.store.forAccount(owner, tx => tx.revokeApiKey(id, f.now().toISOString()));
    const member = (id: string) => ({ id, accountId: f.accountId, name: 'Mia', email: id + '@example.com', role: 'sender' as const, addedAt: f.now().toISOString(), removedAt: null, setup: null });
    const mia = realIds.next('member'), removed = realIds.next('member');
    await f.store.forAccount(f.accountId, async tx => { await tx.insertMember(member(mia)); await tx.insertMember(member(removed)); });
    const own = await f.key(), theirs = await f.key(product), signedIn = (id: string) => ({ accountId: f.accountId, apiKeyId: null, signedInWith: 'email_code' as const, scopes: [], person: { id, name: 'Mia', role: 'sender' as const } });
    const cases = [
      // A key of this account, and the key of a product that acts for its customer.
      [{ ...f.caller, apiKeyId: own }, () => revoke(f.accountId, own), 'key_ended'],
      [{ ...f.caller, apiKeyId: theirs, keyAccountId: product }, () => revoke(product, theirs), 'key_ended'],
      [signedIn(removed), () => f.store.forAccount(f.accountId, tx => tx.updateMember({ ...member(removed), removedAt: f.now().toISOString() })), 'person_removed'],
      // Nobody knows who is behind it.
      [signedIn(mia), () => f.query("UPDATE esign.batches SET data=data#-'{confirmed,signedInWith}' WHERE data->>'state'='running'"), 'person_removed'],
      [f.caller, () => f.query("UPDATE esign.batches SET data=jsonb_set(data,'{confirmed,apiKeyId}','\"key_unknown\"') WHERE data->>'state'='running'"), 'key_ended'],
    ] as const;
    for (const [by, end, reason] of cases) {
      const batch = await f.run(by, f.rows(3));
      await f.work(['send_batch_row'], 1);
      expect(await f.made(batch.id)).toEqual([1]);
      await end();
      planned = 0;
      await f.work();
      // Not even a PDF is made any more.
      expect(planned).toBe(0);
      const { batch: after, counts } = await f.batches.get(by, batch.id);
      expect([after.state, after.stoppedFor, counts, await f.made(batch.id)]).toEqual(['stopped', reason, { waiting: 2, sent: 1, failed: 0 }, [1]]);
    }
    // With a key that works, the rest goes out, and the evidence names that key.
    const [{ id }] = await f.query("SELECT id FROM esign.batches WHERE data->'preparedBy'->>'apiKeyId'=$1", [own]);
    await f.batches.continue(f.caller, id, { confirmedBy: 'Olga Office' }, origin);
    await f.work();
    expect(await f.made(id)).toEqual([1, 2, 3]);
    const keys = await f.query("SELECT DISTINCT e.data->>'apiKeyId' AS key FROM esign.evidence e JOIN esign.requests r ON r.id=e.request_id WHERE r.data->'batch'->>'id'=$1 AND r.data->'batch'->>'row'<>'1'", [id]);
    expect(keys).toEqual([{ key: f.caller.apiKeyId }]);
  } finally { await f.close(); }
}, 60_000);

test.skipIf(!databaseUrl)('a key that is revoked while the PDF is made sends nothing more', async () => {
  const hold = holder('planned'), f = await batchFixture({ gate: hold.gate });
  try {
    const batch = await f.run(f.caller, f.rows(2));
    hold.arm();
    const making = f.worker.tick(['send_batch_row']);
    await hold.here;
    await f.store.forAccount(f.accountId, tx => tx.revokeApiKey(f.caller.apiKeyId!, f.now().toISOString()));
    hold.release();
    await making;
    expect([await f.made(batch.id), (await f.batches.get(f.caller, batch.id)).batch.stoppedFor]).toEqual([[], 'key_ended']);
  } finally { await f.close(); }
}, 60_000);

test.skipIf(!databaseUrl)('a row that fails is left out with its reason, and only what did not go out is tried again', async () => {
  let broken = 2;
  const f = await batchFixture({ gate: async step => { if (step === 'filled' && broken > 0 && (await f.made(id)).length === 1) { broken--; throw new Error('Something broke'); } } });
  let id = '';
  try {
    id = (await f.run(f.caller, f.rows(4))).id;
    await f.query("UPDATE esign.batch_rows SET data=jsonb_set(data,'{values,rent}','\"x\"') WHERE row=3");
    await f.query('UPDATE esign.batch_rows SET data=NULL WHERE row=4');
    // The second row breaks twice without a reason, and the third time it works.
    while (await f.work()) await f.due();
    expect(await f.made(id)).toEqual([1, 2]);
    expect(await f.query('SELECT row,state,reason FROM esign.batch_rows ORDER BY row')).toEqual([{ row: 1, state: 'sent', reason: null }, { row: 2, state: 'sent', reason: null }, { row: 3, state: 'failed', reason: 'invalid_request' }, { row: 4, state: 'failed', reason: 'erased' }]);
    expect((await f.batches.get(f.caller, id)).batch.state).toBe('finished');
    await f.query("UPDATE esign.batch_rows SET data=jsonb_set(data,'{values,rent}','\"5.00\"') WHERE row=3");
    // The mail server refuses the invitation of the second one for good, and takes the first.
    const second = (await f.query("SELECT id,data->'request'->'signers'->0->>'id' AS signer FROM esign.requests WHERE data->'batch'->>'row'='2'"))[0];
    await f.query("DELETE FROM esign.jobs WHERE data->>'kind'='invite_signer' AND data->>'requestId'=$1", [second.id]);
    await f.work(['invite_signer']);
    f.advance(3_600_000);
    await f.batches.continue(f.caller, id, { confirmedBy: 'Olga Office' }, origin);
    await f.work(); await f.work(['invite_signer']);
    expect(await f.made(id)).toEqual([1, 2, 3]);
    expect(f.mail.map(message => message.to.email)).toEqual(['tenant1@example.com', 'tenant2@example.com', 'tenant3@example.com']);
    expect((await f.signing.listEvidence(f.caller, second.id)).map(({ type }) => type)).toEqual(['created', 'sent', 'resent', 'invited']);
    expect(await f.batches.continue(f.caller, id, { confirmedBy: 'X' }, origin).catch(error => error.code)).toBe('invalid_state');
  } finally { await f.close(); }
}, 60_000);

test.skipIf(!databaseUrl)('a batch that lost its work is found again, and never goes on twice', async () => {
  const f = await batchFixture();
  try {
    const batch = await f.run(f.caller, f.rows(3)), quiet = await f.run(f.caller, [f.row(7)]);
    await f.batches.stop(f.caller, quiet.id, origin);
    expect(await f.batches.wakeIdle(10)).toBe(0);
    for (const loss of ['DELETE FROM esign.jobs', 'UPDATE esign.jobs SET failed=true']) {
      await f.query(loss);
      const both = await Promise.all([f.batches.wakeIdle(10), f.batches.wakeIdle(10)]);
      expect(both[0] + both[1]).toBe(1);
      expect((await f.query("SELECT count(*)::int AS n FROM esign.jobs WHERE NOT failed AND data->>'kind'='send_batch_row'"))[0].n).toBe(1);
      await f.work(['send_batch_row'], 1);
    }
    await f.work();
    expect([await f.made(batch.id), await f.made(quiet.id)]).toEqual([[1, 2, 3], []]);
  } finally { await f.close(); }
}, 60_000);

test.skipIf(!databaseUrl)('the same table that is open twice is only sent once, unless the person was told', async () => {
  const f = await batchFixture();
  try {
    const olga = f.person('olga'), confirm = ({ batch }: Awaited<ReturnType<typeof f.prepare>>) => f.batches.confirm(olga, batch.id, { contentSha256: batch.contentSha256, confirmedBy: 'Olga Office' }, origin);
    const tabs = [await f.prepare(olga, f.rows(3)), await f.prepare(olga, [f.row(3), f.row(4)])];
    // Both get as far as they can before either may start.
    await f.query('BEGIN');
    await f.query("SELECT pg_advisory_xact_lock(hashtextextended('esign.batch:' || $1,0))", [f.accountId]);
    const started = Promise.allSettled(tabs.map(confirm));
    await new Promise(resolve => setTimeout(resolve, 1000));
    await f.query('COMMIT');
    const both = await started;
    expect(both.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected']);
    expect((both.find(({ status }) => status === 'rejected') as PromiseRejectedResult).reason).toMatchObject({ code: 'invalid_state', issues: [{ message: expect.stringContaining('One of these documents was sent with the same texts since') }] });
    await f.work();
    const late = tabs[both.findIndex(({ status }) => status === 'rejected')]!;
    await expect(confirm(late)).rejects.toMatchObject({ code: 'invalid_state' });
    // Whoever checks again sees it, and can then decide to send it once more.
    const told = await f.prepare(olga, [f.row(3)]);
    expect(told.sentBefore).toHaveLength(1);
    expect((await confirm(told)).state).toBe('running');
  } finally { await f.close(); }
}, 60_000);

test.skipIf(!databaseUrl)('a stopped batch that goes on leaves out what went out with another table since, unless somebody wants it', async () => {
  const f = await batchFixture();
  try {
    const olga = f.person('olga'), first = await f.run(olga, f.rows(4)), goOn = (evenIfSentBefore = false) => f.batches.continue(olga, first.id, { confirmedBy: 'Olga Office', evenIfSentBefore }, origin);
    await f.work(['send_batch_row'], 1);
    await f.batches.stop(olga, first.id, origin);
    f.advance(1000);
    const second = await f.run(olga, [f.row(2), f.row(3)]);
    await f.work();
    const view = async () => (await f.batches.getForOffice(olga, first.id)).rows.map(({ status, reason, sentBefore }) => [status, reason, sentBefore !== null]);
    expect(await view()).toEqual([['sent', null, false], ['waiting', null, true], ['waiting', null, true], ['waiting', null, false]]);
    await goOn(); await f.work();
    expect([await f.made(second.id), await f.made(first.id)]).toEqual([[1, 2], [1, 4]]);
    expect(await view()).toEqual([['sent', null, false], ['failed', 'sent_before', true], ['failed', 'sent_before', true], ['sent', null, false]]);
    await expect(goOn()).rejects.toMatchObject({ code: 'invalid_state', issues: [{ message: expect.stringContaining('went out with another table since') }] });
    expect((await f.batches.get(olga, first.id)).batch.state).toBe('finished');
    await goOn(true); await f.work();
    expect(await f.made(first.id)).toEqual([1, 2, 3, 4]);
  } finally { await f.close(); }
}, 60_000);

test.skipIf(!databaseUrl)('two rows of one table with the same texts are not taken for another table', async () => {
  const f = await batchFixture();
  try {
    const batch = await f.run(f.caller, [1, 2].map(n => ({ ...f.row(1), metadata: { copy: String(n) } })));
    await f.work(['send_batch_row'], 1);
    await f.batches.stop(f.caller, batch.id, origin);
    await f.batches.continue(f.caller, batch.id, { confirmedBy: 'Olga Office' }, origin);
    await f.work();
    expect(await f.made(batch.id)).toEqual([1, 2]);
  } finally { await f.close(); }
}, 60_000);

test.skipIf(!databaseUrl)('what was checked is not sent with a template that was put away, and is only looked at before it is sent', async () => {
  const f = await batchFixture();
  try {
    const olga = f.person('olga'), { batch } = await f.prepare(olga, f.rows(2)), look = () => f.store.forAccount(f.accountId, tx => f.batches.look(olga, batch.id, 2, tx));
    const confirm = () => f.batches.confirm(olga, batch.id, { contentSha256: batch.contentSha256, confirmedBy: 'Olga Office' }, origin);
    await expect(look()).resolves.toBeTypeOf('function');
    await f.templates.setArchived(f.caller, f.template.id, true);
    await expect(confirm()).rejects.toMatchObject({ code: 'template_archived' });
    expect((await f.batches.get(olga, batch.id)).batch.state).toBe('checked');
    await f.templates.setArchived(f.caller, f.template.id, false);
    await confirm();
    // The texts of the second row are still there, because it did not go out yet.
    expect((await f.query('SELECT data IS NOT NULL AS kept FROM esign.batch_rows WHERE batch_id=$1 AND row=2', [batch.id]))[0].kept).toBe(true);
    await expect(look()).rejects.toMatchObject({ code: 'not_found' });
  } finally { await f.close(); }
}, 60_000);

test.skipIf(!databaseUrl)('a document whose email could not be delivered is not sent again either, when the same went out with another table since', async () => {
  const f = await batchFixture();
  try {
    const olga = f.person('olga'), emails = (n: number) => f.mail.filter(({ to }) => to.email === `tenant${n}@example.com`).length, work = () => f.work(['send_batch_row', 'invite_signer']);
    f.refuseMail(true);
    const first = await f.run(olga, f.rows(2)), goOn = (evenIfSentBefore = false) => f.batches.continue(olga, first.id, { confirmedBy: 'Olga Office', evenIfSentBefore }, origin);
    await work();
    // As after the last of many tries.
    await f.query("UPDATE esign.jobs SET failed=true WHERE data->>'kind'='invite_signer'");
    f.refuseMail(false); f.advance(1000);
    await f.run(olga, [f.row(1)]); await work();
    const view = async () => (await f.batches.getForOffice(olga, first.id)).rows.map(({ status, undelivered, sentBefore }) => [status, undelivered, sentBefore !== null]);
    expect([await view(), emails(1), emails(2)]).toEqual([[['sent', true, true], ['sent', true, false]], 1, 0]);
    await goOn(); await work();
    expect([await view(), emails(1), emails(2)]).toEqual([[['sent', true, true], ['sent', false, false]], 1, 1]);
    await expect(goOn()).rejects.toMatchObject({ code: 'invalid_state' });
    await goOn(true); await work();
    expect([await view(), emails(1), emails(2)]).toEqual([[['sent', false, false], ['sent', false, false]], 2, 1]);
    expect(await f.made(first.id)).toEqual([1, 2]);
  } finally { await f.close(); }
}, 60_000);

test.skipIf(!databaseUrl)('a row can name the language of each person, and everybody else has the one of the customer', async () => {
  const languages = new Map(madeLanguages('pl', 'ro')), f = await batchFixture({ languages });
  try {
    await f.signing.saveAccountLanguage(f.caller, { language: 'ro' });
    const say = (n: number, language?: string) => { const made = f.row(n); return { ...made, people: made.people.map(person => person.role === 'tenant' && language ? { ...person, language } : person) }; };
    const batch = await f.run(f.person('olga'), [say(1, 'pl'), say(2), say(3, 'en-GB')]);
    await f.work();
    const spoken = async (id: string) => (await f.query("SELECT data->'request'->'signers' AS signers FROM esign.requests WHERE data->'batch'->>'id'=$1 ORDER BY (data->'batch'->>'row')::int", [id])).map(({ signers }) => signers.map((each: { language?: string }) => each.language ?? 'English'));
    expect([await f.made(batch.id), await spoken(batch.id)]).toEqual([[1, 2, 3], [['pl', 'ro'], ['ro', 'ro'], ['English', 'ro']]]);
    // Switched off after somebody confirmed: nobody is left out, and nobody gets the language of somebody else.
    const later = await f.run(f.person('olga'), [say(4, 'pl')]); languages.delete('pl'); await f.work();
    expect(await spoken(later.id)).toEqual([['English', 'ro']]);
  } finally { await f.close(); }
});

test.skipIf(!databaseUrl)('a table whose emails reached nobody is no reason to leave anybody out', async () => {
  const f = await batchFixture();
  try {
    const olga = f.person('olga'), emails = (n: number) => f.mail.filter(({ to }) => to.email === `tenant${n}@example.com`).length, work = () => f.work(['send_batch_row', 'invite_signer']);
    f.refuseMail(true);
    const first = await f.run(olga, f.rows(2)), goOn = (evenIfSentBefore = false) => f.batches.continue(olga, first.id, { confirmedBy: 'Olga Office', evenIfSentBefore }, origin);
    await work(); f.advance(1000);
    const second = await f.run(olga, [f.row(1)]); await work();
    // As after the last of many tries.
    await f.query("UPDATE esign.jobs SET failed=true WHERE data->>'kind'='invite_signer'");
    f.refuseMail(false);
    const view = async () => (await f.batches.getForOffice(olga, first.id)).rows.map(({ status, reason, undelivered, sentBefore }) => [status, reason, undelivered, sentBefore !== null]);
    expect(await view()).toEqual([['sent', null, true, false], ['sent', null, true, false]]);
    // Of two people who sign, one got it. That counts.
    const reached = (generation: number) => f.query("UPDATE esign.requests SET data=jsonb_set(data,'{signerSecrets,1,sentGeneration}',$2::jsonb) WHERE data->'batch'->>'id'=$1", [second.id, String(generation)]);
    await reached(1); expect((await view())[0]![3]).toBe(true); await reached(0);
    // Once the second table went on, it does count. Then somebody wants both all the same and stops at once: the first document stays as it was.
    f.advance(1000);
    await f.batches.continue(olga, second.id, { confirmedBy: 'Olga Office' }, origin); await work();
    await goOn(true); await f.batches.stop(olga, first.id, origin);
    await goOn(); await work();
    expect([await view(), emails(1), emails(2)]).toEqual([[['sent', null, true, true], ['sent', null, false, false]], 1, 1]);
  } finally { await f.close(); }
}, 60_000);
