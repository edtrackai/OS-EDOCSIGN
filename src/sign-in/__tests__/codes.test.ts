import { setTimeout as delay } from 'node:timers/promises';
import { expect, test } from 'vitest';
import { LIMITS, type EmailMessage, type Logger } from '../../contract/index.js';
import { createLogger } from '../../config/logger.js';
import { integration, until } from '../../__tests__/integration-fixture.js';
import { realIds } from '../../lifecycle/index.js';
import { MailDeliveryError } from '../../mail/index.js';
import { databaseUrl } from '../../store/__tests__/database.js';
import { createSignInService } from '../index.js';
import { boundedQueue } from '../queue.js';
import { giveDevice, memberFixture, server } from './fixture.js';

const MINUTE = 60_000, email = 'ada@example.com';
const codeIn = (message: EmailMessage) => /^[0-9A-Z]{5}-[0-9A-Z]{5}$/m.exec(message.text)![0];
const refusal = { code: 'sign_in_refused' };

async function setup(queues?: Parameters<typeof createSignInService>[0]['queues']) {
  const f = await memberFixture(), mail: EmailMessage[] = [], lines: string[] = [], logger: Logger = createLogger(line => lines.push(line));
  let sending: (message: EmailMessage) => Promise<void> = async () => {};
  const service = createSignInService({ store: f.db.store, clock: f.clock, ids: realIds, logger, linkKey: f.linkKey, baseUrl: 'https://signing.example.com', queues,
    mailer: { async send(message) { await sending(message); mail.push(message); } } });
  const a = await f.account('Example Ltd'), add = async (address = email, role: 'sender' | 'manager' = 'sender', account = a) => (await f.members.add(account, { name: 'Ada', email: address, role }, server)).memberId;
  /** The codes that were sent for this request, newest last. */
  const ask = async (address = email) => { const before = mail.length; await service.ask(address); return mail.slice(before).filter(message => message.text.includes('type this code')).map(codeIn); };
  return { ...f, service, mail, lines, a, add, ask, mailer: (send: typeof sending) => { sending = send; } };
}

test.skipIf(!databaseUrl)('a stranger who asks all the time cannot keep somebody out, and a code that was sent works for another 15 minutes at least', async () => {
  const f = await setup();
  try {
    await f.add();
    const sent: { code: string; at: number }[] = [];
    let time = 0;
    const flood = async (minutes: number) => { for (let n = 0; n < minutes; n++) { for (const code of await f.ask()) sent.push({ code, at: time }); f.advance(MINUTE); time += MINUTE; } };
    await flood(200);
    // Two in 45 minutes, and at every moment of these hours one of them works for 15 minutes more.
    expect(sent.map(({ at }) => at / MINUTE)).toEqual([0, 1, 45, 46, 90, 91, 135, 136, 180, 181]);
    for (let minute = 2; minute < 200; minute++) expect(Math.max(...sent.filter(({ at }) => at <= minute * MINUTE).map(({ at }) => at / MINUTE + 60 - minute)), String(minute)).toBeGreaterThanOrEqual(15);
    // The person signs in with the newest, signs out, and gets a new one at once, although the two were used up.
    const first = await f.service.enter(email, sent.at(-1)!.code);
    expect(first.stage).toBe('signed_in');
    await f.db.store.forAccount(f.a, tx => tx.endSignIn(first.id, f.clock.now().toISOString()));
    const [next] = await f.ask();
    expect((await f.service.enter(' ADA@example.com ', next!.toLowerCase().replace('-', ' '))).id).not.toBe(first.id);
  } finally { await f.close(); }
}, 60_000);

test.skipIf(!databaseUrl)('a code works once, for 60 minutes, for its own address, and ends the others', async () => {
  const f = await setup();
  try {
    await f.add(); await f.add('ben@example.com');
    const [one] = await f.ask(), [two] = await f.ask(), [bens] = await f.ask('ben@example.com');
    expect(await f.ask()).toEqual([]);
    for (const [address, code] of [[email, bens!], ['ben@example.com', one!], ['nobody@example.com', one!], ['', one!], [email, ''], [email, 'AAAAA-AAAAA']] as [string, string][]) await expect(f.service.enter(address, code), address + code).rejects.toMatchObject(refusal);
    // However many wrong ones were tried, the right one works, and only once.
    for (let n = 0; n < 30; n++) await expect(f.service.enter(email, 'AAAAA-AAAA' + n % 10)).rejects.toMatchObject(refusal);
    const both = await Promise.allSettled([f.service.enter(email, one!), f.service.enter(email, one!)]);
    expect(both.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected']);
    for (const code of [one!, two!]) await expect(f.service.enter(email, code)).rejects.toMatchObject(refusal);
    // Both codes at the same moment, each twice: one sign-in, every time.
    for (let round = 0; round < 10; round++) {
      const [x] = await f.ask(), [y] = await f.ask();
      const tries = await Promise.allSettled([x, y, x, y].map(code => f.service.enter(email, code!)));
      expect(tries.filter(({ status }) => status === 'fulfilled'), String(round)).toHaveLength(1);
    }
    f.advance(60 * MINUTE - 1000);
    const [late] = await f.ask();
    await f.service.enter('ben@example.com', bens!);
    f.advance(60 * MINUTE);
    await expect(f.service.enter(email, late!)).rejects.toMatchObject(refusal);
  } finally { await f.close(); }
}, 30_000);

test.skipIf(!databaseUrl)('two requests at once send two codes at most, and what the mail server refuses does not count', async () => {
  const f = await setup();
  try {
    await f.add();
    const other = createSignInService({ store: f.db.store, clock: f.clock, ids: realIds, logger: createLogger(() => {}), linkKey: f.linkKey, baseUrl: 'https://signing.example.com', mailer: { async send(message) { f.mail.push(message); } } });
    for (let round = 0; round < 5; round++) {
      await Promise.all([f.service.ask(email), other.ask(email), f.service.ask(email), other.ask(email)]);
      await Promise.all([f.service.ask(email), other.ask(email)]);
      expect(f.mail.splice(0)).toHaveLength(2);
      f.advance(46 * MINUTE);
    }
    f.mailer(async () => { throw new MailDeliveryError('EENVELOPE', 550); });
    for (let n = 0; n < 5; n++) expect(await f.ask()).toEqual([]);
    expect(f.lines.filter(line => line.includes('sign_in_email_not_accepted'))).toHaveLength(5);
    f.mailer(async () => {});
    expect(await f.ask()).toHaveLength(1);
    // The mail server took it, and then the connection broke. Nobody can cause more than two of these.
    await f.db.store.forAccount(f.a, async tx => { const [member] = await tx.listMembers(); await tx.endSignInCodes(member!.id, f.clock.now().toISOString()); });
    const taken: string[] = [];
    f.mailer(async message => { taken.push(codeIn(message)); throw new MailDeliveryError('ECONNECTION'); });
    for (let n = 0; n < 20; n++) await f.ask();
    expect(taken).toHaveLength(2);
    expect((await f.service.enter(email, taken[0]!)).stage).toBe('signed_in');
    f.mailer(async () => {});
    // While one is on its way it counts, and when the service stopped in the middle it counts for two minutes only.
    await f.db.store.forAccount(f.a, async tx => { const [member] = await tx.listMembers(); await tx.endSignInCodes(member!.id, f.clock.now().toISOString()); });
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    f.mailer(() => held);
    const asked = [f.service.ask(email)];
    await until(async () => (await f.admin.query("SELECT 1 FROM esign.sign_in_codes WHERE data->>'delivery'='sending'")).rowCount || undefined);
    await other.ask(email); await other.ask(email);
    expect(f.mail.splice(0)).toHaveLength(2);
    f.advance(LIMITS.signInCodeSendingMinutes * MINUTE);
    await other.ask(email);
    expect(f.mail.splice(0)).toHaveLength(1);
    release(); await Promise.all(asked);
  } finally { await f.close(); }
}, 60_000);

test.skipIf(!databaseUrl)('each company sends its own code, a manager with a device gets none, and whoever was removed gets nothing', async () => {
  const f = await setup();
  try {
    const b = await f.account('Other Ltd'), mine = await f.add(), theirs = await f.add(email, 'manager', b);
    const [first, second] = await f.ask(), messages = f.mail.splice(0);
    const byCompany = Object.fromEntries(messages.map(message => [message.subject, codeIn(message)]));
    expect(Object.keys(byCompany).sort()).toEqual(['Sign in to Example Ltd', 'Sign in to Other Ltd']);
    expect(first).not.toBe(second);
    expect(await f.service.enter(email, byCompany['Sign in to Example Ltd']!)).toMatchObject({ accountId: f.a, stage: 'signed_in' });
    // A manager gets no further than setting up a device.
    expect(await f.service.enter(email, byCompany['Sign in to Other Ltd']!)).toMatchObject({ accountId: b, stage: 'set_up' });
    const waiting = (await f.ask()).length;
    expect(waiting).toBe(2);
    const late = codeIn(f.mail.splice(0).find(message => message.subject.includes('Other'))!);
    await giveDevice(f.db.store, b, theirs);
    await expect(f.service.enter(email, late)).rejects.toMatchObject(refusal);
    await f.members.remove(f.a, mine, server);
    await f.ask(); await f.ask(); f.advance(23 * 60 * MINUTE); await f.ask();
    // Only the one that says to use the device, once a day.
    expect(f.mail.map(message => [message.subject, message.text.includes('with the button "Sign in with this device"')])).toEqual([['Sign in to Other Ltd', true]]);
    f.advance(61 * MINUTE);
    await f.ask();
    expect(f.mail.splice(0)).toHaveLength(2);
    await f.ask('nobody@example.com');
    expect(f.mail).toEqual([]);
  } finally { await f.close(); }
}, 30_000);

test.skipIf(!databaseUrl)('the email says where and for how long, and the code is nowhere else: not in the subject, the database or the log', async () => {
  const f = await setup();
  try {
    const company = await f.account('Smith & <b>Sons</b>'), setupCode = (await f.members.add(company, { name: 'Ada', email, role: 'manager' }, server)).setupCode!;
    f.mailer(async message => { if (f.mail.length) throw new Error(message.text); });
    const [code] = await f.ask();
    await f.ask();
    await f.service.enter(email, 'AAAAA-AAAAA').catch(() => {});
    const { subject, text, html, to } = f.mail[0]!;
    expect([subject, to.email]).toEqual(['Sign in to Smith & <b>Sons</b>', email]);
    expect(text.startsWith('Hello Ada,\n\nSomebody asked ')).toBe(true);
    expect(text.indexOf(code!)).toBeGreaterThan(120);
    expect(text).toContain('at https://signing.example.com with your email address');
    expect(text).toContain('It works once, within 60 minutes.');
    expect(html).toContain('Smith &#38; &#60;b&#62;Sons');
    expect(html).not.toContain('<b>Sons');
    expect(html).toContain(code);
    const tables = (await f.admin.query("SELECT tablename FROM pg_tables WHERE schemaname='esign'")).rows.map(row => row.tablename as string);
    let everything = f.lines.join('\n');
    for (const table of tables) everything += (await f.admin.query(`SELECT coalesce(string_agg(t::text,' '),'') AS text FROM esign.${table} t`)).rows[0].text;
    expect(everything).toContain('sign_in_email_not_accepted');
    for (const secret of [code!, code!.replace('-', ''), setupCode]) expect(everything.toUpperCase()).not.toContain(secret);
    expect(f.lines.join('\n')).not.toContain('ada@');
  } finally { await f.close(); }
}, 30_000);

test('a queue takes a few at a time, keeps the same name once while it waits, and refuses when it is full', async () => {
  const queue = boundedQueue(1, 2), order: string[] = [];
  const releases: (() => void)[] = [];
  const work = (name: string) => () => { order.push(name); return new Promise<void>(resolve => releases.push(resolve)); };
  const first = queue.add('a', work('a'))!;
  await delay(5);
  const again = queue.add('a', work('a again'))!, same = queue.add('a', work('never'))!, second = queue.add('b', work('b'))!;
  expect([same === again, queue.add('c', work('c'))]).toEqual([true, null]);
  for (let n = 0; n < 3; n++) { releases[n]!(); await delay(5); }
  await Promise.all([first, again, second]);
  expect(order).toEqual(['a', 'a again', 'b']);
  expect(queue.add('c', async () => {})).not.toBeNull();
});

test.skipIf(!databaseUrl)('the page gets the same answer at once for every address, only our own page may ask, and a shutdown waits for the email', async () => {
  const f = await integration({ SIGN_IN: 'email' });
  try {
    const service = await f.start(), base = f.config.baseUrl, { accountId } = await f.account(service);
    await service.members.add(accountId, { name: 'Ada', email, role: 'sender' }, server);
    const ask = (body: unknown, headers: Record<string, string> = { 'sec-fetch-site': 'same-origin' }) => fetch(base + '/sign-in/code', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
    for (const headers of [{ 'sec-fetch-site': 'same-site' }, { 'sec-fetch-site': 'cross-site', origin: base }, { 'sec-fetch-site': 'none' }, { origin: 'https://app.example.com' }, { origin: 'null' }, {}, { 'sec-fetch-site': 'same-origin', 'content-type': 'text/plain' }] as Record<string, string>[])
      expect((await ask({ email }, headers)).status, JSON.stringify(headers)).toBe(400);
    // With a mail server that does not answer.
    const release = f.holdMail();
    const answer = async (address: string, headers?: Record<string, string>) => { const start = performance.now(), response = await ask({ email: address }, headers), { date: _date, 'x-request-id': _id, ...rest } = Object.fromEntries(response.headers); return { status: response.status, body: await response.text(), rest, ms: performance.now() - start }; };
    const known = await answer(email), unknown = await answer('nobody@example.com', { origin: base });
    expect(known).toMatchObject({ status: 202, body: '{}' });
    expect({ ...unknown, ms: 0 }).toEqual({ ...known, ms: 0 });
    for (const { ms } of [known, unknown]) expect(ms).toBeLessThan(1500);
    for (const wrong of [{}, { email: 'x' }, { email, more: 1 }]) expect((await ask(wrong)).status).toBe(400);
    const closing = service.close();
    let closed = false;
    void closing.then(() => { closed = true; });
    await delay(500);
    expect(closed).toBe(false);
    release();
    await closing;
    expect(f.mail.map(message => message.to.email)).toEqual([email]);
    expect(f.logs.join('\n')).not.toContain('ada@');
  } finally { await f.close(); }
}, 30_000);

test.skipIf(!databaseUrl)('one network can ask 60 times a minute, for whatever address', async () => {
  const f = await integration({ SIGN_IN: 'email' });
  try {
    await f.start();
    const answers = [];
    for (let n = 0; n < 61; n++) answers.push((await fetch(f.config.baseUrl + '/sign-in/code', { method: 'POST', headers: { 'content-type': 'application/json', origin: f.config.baseUrl }, body: JSON.stringify({ email: n % 2 ? 'nobody@example.com' : n + '@example.com' }) })).status);
    expect(answers).toEqual([...Array(60).fill(202), 429]);
  } finally { await f.close(); }
}, 30_000);
