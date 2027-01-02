import pg from 'pg';
import { expect, it } from 'vitest';
import { databaseUrl } from '../../store/__tests__/database.js';
import { realIds } from '../index.js';
import { fixture, origin } from './fixture.js';
import type { EmailMessage, Job } from '../../contract/index.js';
import { MailDeliveryError, type CancellableMailer } from '../../mail/index.js';

const HOUR = 3_600_000, DAY = 24 * HOUR;
type Reminder = Extract<Job, { kind: 'remind_signer' }>;
const test = it.skipIf(!databaseUrl);

/** The clock starts at midnight on 1 January 2026. */
async function setup(accountEmailsPerDay?: number, mailer?: CancellableMailer) {
  const f = await fixture(undefined, accountEmailsPerDay, mailer);
  const take = async () => {
    const claimed = await f.db.store.system.claimJobs(100, 60, ['remind_signer']);
    for (const { id, attempt } of claimed) await f.db.store.system.completeClaim(id, attempt);
    return claimed.map(({ job }) => job as Reminder);
  };
  const reminders = () => f.messages.filter(message => message.subject.startsWith('Reminder: '));
  return { ...f, reminders,
    /** What the worker does: look for what is due, and do it. Returns how many emails went out. */
    async turn() {
      const before = reminders().length;
      await f.service.remindDue(100);
      for (const job of await take()) await f.service.runRemindSigner(job);
      return reminders().length - before;
    },
    /** The job as a worker holds it, while something else happens. */
    async held(): Promise<Reminder> { await f.service.remindDue(100); return (await take())[0]!; },
    async ask(orders: number[], remindEveryDays: number | null = 3, expiresInDays = 90) {
      const request = await f.create(orders, true, undefined, { title: 'Lease', remindEveryDays, expiresInDays });
      await f.invite();
      return request;
    },
    state: async (id: string) => (await f.service.getRequest(f.caller, id)).reminders,
    events: async (id: string) => (await f.service.listEvidence(f.caller, id)).filter(event => event.type === 'reminded'),
  };
}
const at = (days: number, hours = 0) => new Date(Date.UTC(2026, 0, 1) + days * DAY + hours * HOUR).toISOString();

test('reminds every three days with the same link, five times and no more', async () => {
  const f = await setup();
  try {
    const { id } = await f.ask([1]);
    expect(await f.state(id)).toEqual({ everyDays: 3, sent: 0, nextAt: at(3) });
    f.advance(3 * DAY - 1);
    expect(await f.turn()).toBe(0);
    f.advance(1);
    expect(await f.turn()).toBe(1);
    const [invitation, reminder] = f.messages;
    expect(reminder!.subject).toBe('Reminder: ' + invitation!.subject);
    expect(f.token(1)).toBe(f.token(0));
    expect(reminder!.messageId).toBe(invitation!.messageId + '.r1');
    expect(reminder!.text).toContain('Please do it by 1 April 2026 at 00:00 UTC.');
    expect(reminder!.text).toContain('you can also decline there. You do not need an account. If you decline, the reminders stop.');
    expect(await f.state(id)).toEqual({ everyDays: 3, sent: 1, nextAt: at(6) });
    // Looking again sends nothing.
    expect(await f.turn()).toBe(0);
    for (let count = 2; count <= 5; count++) { f.advance(3 * DAY); expect(await f.turn()).toBe(1); }
    expect(await f.state(id)).toEqual({ everyDays: 3, sent: 5, nextAt: null });
    f.advance(30 * DAY);
    expect(await f.turn()).toBe(0);
    expect((await f.events(id)).map(event => [event.signerId, event.occurredAt])).toEqual([3, 6, 9, 12, 15].map(day => [expect.stringMatching(/^sgn_/), at(day)]));
    // Opening the document does not stop or renew anything, and the link of the first email still signs.
    await f.sign(id, f.token(0));
    expect((await f.service.getRequest(f.caller, id)).status).toBe('completing');
  } finally { await f.db.close(); }
});

test('counts for each person from their own invitation, and only reminds who has not signed', async () => {
  const f = await setup();
  try {
    const { id } = await f.ask([1, 1, 2]);
    f.advance(2 * DAY);
    await f.sign(id, f.token(0));
    f.advance(DAY);
    expect(await f.turn()).toBe(1);
    expect(f.reminders().map(message => message.to.email)).toEqual(['signer1@example.com']);
    f.advance(DAY);
    await f.sign(id, f.token(1));
    await f.invite();
    expect(await f.state(id)).toEqual({ everyDays: 3, sent: 1, nextAt: at(7) });
    f.advance(3 * DAY - 1);
    expect(await f.turn()).toBe(0);
    f.advance(1);
    expect(await f.turn()).toBe(1);
    expect(f.reminders().at(-1)!.to.email).toBe('signer2@example.com');
  } finally { await f.db.close(); }
});

test('new links start the days again, but not the number', async () => {
  const f = await setup();
  try {
    const { id } = await f.ask([1]);
    f.advance(3 * DAY);
    await f.turn();
    f.advance(2 * DAY);
    await f.service.resendRequest(f.caller, id, origin);
    // Not before the mail server has accepted the new link.
    expect(await f.state(id)).toEqual({ everyDays: 3, sent: 1, nextAt: null });
    await f.invite();
    expect(await f.state(id)).toEqual({ everyDays: 3, sent: 1, nextAt: at(8) });
    f.advance(3 * DAY);
    expect(await f.turn()).toBe(1);
    expect(f.token(f.messages.length - 1)).toBe(f.token(f.messages.length - 2));
    expect(f.reminders().at(-1)!.messageId).toMatch(/\.2\.r2$/);
    expect(await f.state(id)).toMatchObject({ sent: 2 });
  } finally { await f.db.close(); }
});

test('has the logo with the name next to it and the button in the colour of the sender, like the invitation', async () => {
  const f = await setup();
  const admin = new pg.Client({ connectionString: f.db.adminUrl });
  await admin.connect();
  try {
    await admin.query('INSERT INTO esign.looks VALUES($1,$2,$3,300,100)', [f.caller.accountId, '#174a80', Buffer.from('picture')]);
    await f.ask([1]);
    f.advance(3 * DAY);
    expect(await f.turn()).toBe(1);
    for (const mail of f.messages) {
      expect(Buffer.from(mail.logo!).toString()).toBe('picture');
      expect(mail.html).toMatch(/^<p [^]*<table[^]*<img src="cid:[^"]+" alt="" width="132" height="44"[^]*Sender<\/td>[^]*background:#174a80[^]*>Open the document to sign<\/a>/);
    }
    // Without them it is as plain as the invitation, and has no logo at all.
    await admin.query('DELETE FROM esign.looks');
    f.advance(3 * DAY);
    expect(await f.turn()).toBe(1);
    expect(f.reminders()[1]).not.toHaveProperty('logo');
    expect(f.reminders()[1]!.html).toMatch(/^<p style="[^"]*">Sent through a signing service\. It has not checked the name of the sender\.<\/p><p style="[^"]*">Hello Signer 0,<\/p>[^]*<\/p><p><a href="[^"]+">Open the document to sign<\/a><\/p><p style="[^"]*">https:[^<]+<\/p>$/);
  } finally { await admin.end(); await f.db.close(); }
});

test('goes again without a logo that the mail server refuses, and that is one try, one email and one record', async () => {
  const tried: EmailMessage[] = [];
  let stuck: Promise<void> | undefined;
  const f = await setup(undefined, { async send(message) {
    tried.push(message);
    if (message.logo) throw new MailDeliveryError('EMESSAGE', 554);
    await stuck;
  } });
  const admin = new pg.Client({ connectionString: f.db.adminUrl });
  await admin.connect();
  const budget = async (id: string) => (await admin.query("SELECT data#>'{signerSecrets,0,reminder}' AS reminder FROM esign.requests WHERE id=$1", [id])).rows[0].reminder;
  const pictures = () => tried.splice(0).map(message => [message.subject.startsWith('Reminder: '), !!message.logo]);
  const twice = [[true, true], [true, false]];
  const used = async (day: string) => (await admin.query("SELECT recipient='' AS account,hits FROM esign.email_allowances WHERE day=$1 ORDER BY recipient", [day])).rows;
  try {
    await admin.query('INSERT INTO esign.looks VALUES($1,NULL,$2,300,100)', [f.caller.accountId, Buffer.from('picture')]);
    const { id } = await f.ask([1]);
    pictures();
    f.advance(3 * DAY);
    await f.turn();
    expect(pictures()).toEqual(twice);
    expect(await budget(id)).toEqual({ sent: 1, tries: 1, nextAt: at(6) });
    expect(await used('2026-01-04')).toEqual([{ account: true, hits: 1 }, { account: false, hits: 1 }, { account: false, hits: 1 }]);
    expect(await f.events(id)).toHaveLength(1);

    // The service stops between the two: the first was refused, and nobody knows what happened to the second.
    f.advance(3 * DAY);
    const job = await f.held();
    let release = () => {};
    stuck = new Promise(resolve => { release = resolve; });
    const stopped = f.service.runRemindSigner(job);
    await expect.poll(() => tried.length).toBe(2);
    stuck = undefined;
    // Another worker gets the same job, and looks for new ones too. Nothing goes out, and nothing is recorded that nobody knows.
    await f.service.runRemindSigner(job); await f.turn();
    expect(pictures()).toEqual(twice);
    expect(await budget(id)).toEqual({ sent: 1, tries: 2, nextAt: at(7) });
    expect(await f.events(id)).toHaveLength(1);
    // A day later it goes out once more. The answer to the old one comes after that, and does not count again. After a try that failed, the logo stays out from the start.
    f.advance(DAY);
    await f.turn();
    expect(pictures()).toEqual([[true, false]]);
    release(); await stopped;
    expect(await budget(id)).toEqual({ sent: 2, tries: 3, nextAt: at(10) });
    expect((await f.events(id)).map(event => event.occurredAt)).toEqual([at(3), at(7)]);
  } finally { await admin.end(); await f.db.close(); }
});

test('can be stopped, started and changed, each time counted from then', async () => {
  const f = await setup();
  try {
    const { id } = await f.ask([1]);
    f.advance(3 * DAY);
    await f.turn();
    f.advance(2 * DAY);
    // The same again changes nothing, so software may repeat its call.
    expect((await f.service.changeReminders(f.caller, id, 3)).reminders).toEqual({ everyDays: 3, sent: 1, nextAt: at(6) });
    expect((await f.service.changeReminders(f.caller, id, null)).reminders).toBeNull();
    f.advance(20 * DAY);
    expect(await f.turn()).toBe(0);
    expect((await f.service.changeReminders(f.caller, id, 7)).reminders).toEqual({ everyDays: 7, sent: 1, nextAt: at(32) });
    expect(await f.turn()).toBe(0);
    f.advance(7 * DAY);
    expect(await f.turn()).toBe(1);
    expect(await f.state(id)).toEqual({ everyDays: 7, sent: 2, nextAt: at(39) });
    for (const wrong of [0, 31, 1.5, '3' as never, undefined as never])
      await expect(f.service.changeReminders(f.caller, id, wrong)).rejects.toMatchObject({ code: 'invalid_request' });
    await expect(f.service.changeReminders(f.other, id, null)).rejects.toMatchObject({ code: 'not_found' });
    await f.service.voidRequest(f.caller, id, 'Over', origin);
    await expect(f.service.changeReminders(f.caller, id, 3)).rejects.toMatchObject({ code: 'invalid_state' });
  } finally { await f.db.close(); }
});

test('a server that was off for weeks sends one reminder and not five', async () => {
  const f = await setup();
  try {
    const { id } = await f.ask([1]);
    f.advance(17 * DAY);
    expect(await f.turn()).toBe(1);
    expect(await f.turn()).toBe(0);
    expect(await f.state(id)).toEqual({ everyDays: 3, sent: 1, nextAt: at(20) });
  } finally { await f.db.close(); }
});

test('nothing goes out in the last twelve hours or after the end', async () => {
  const f = await setup();
  try {
    // Day 3 minus 12 hours is the last moment.
    expect(await f.state((await f.ask([1], 3, 3)).id)).toEqual({ everyDays: 3, sent: 0, nextAt: null });
    const { id } = await f.ask([1], 2, 3);
    expect(await f.state(id)).toMatchObject({ nextAt: at(2) });
    const job = await (async () => { f.advance(2 * DAY); return f.held(); })();
    f.advance(12 * HOUR + 1);
    await f.service.runRemindSigner(job);
    expect(f.reminders()).toEqual([]);
    expect(await f.state(id)).toMatchObject({ sent: 0, nextAt: null });
    f.advance(DAY);
    expect(await f.turn()).toBe(0);
  } finally { await f.db.close(); }
});

const afterwards: Record<string, (f: Awaited<ReturnType<typeof setup>>, id: string) => Promise<unknown>> = {
  'the person signed': (f, id) => f.sign(id, f.token(0)),
  'the person declined': (f, id) => f.service.decline(id, f.token(0), {}, origin),
  'the request was cancelled': (f, id) => f.service.voidRequest(f.caller, id, 'Over', origin),
  'the request ran out': async (f, id) => { f.advance(91 * DAY); await f.service.expireDue(10); expect((await f.service.getRequest(f.caller, id)).status).toBe('expired'); },
  'reminders were stopped': (f, id) => f.service.changeReminders(f.caller, id, null),
  'another number of days was chosen': (f, id) => f.service.changeReminders(f.caller, id, 10),
  'new links went out': async (f, id) => { await f.service.resendRequest(f.caller, id, origin); await f.invite(); },
  'the operator replaced the links': async (f) => { f.linkKey.fill(7); await f.db.store.reissueLinks(f.linkKey, at(3), realIds); await f.invite(); },
  'the same reminder was sent by another worker': async f => { expect(await f.turn()).toBe(2); },
};
it.skipIf(!databaseUrl).each(Object.keys(afterwards))('a reminder that waits in the queue sends nothing when %s', async what => {
  const f = await setup();
  try {
    const { id } = await f.ask([1, 1]);
    f.advance(3 * DAY);
    const job = await f.held();
    expect(job).toMatchObject({ requestId: id, number: 1, dueAt: at(3) });
    await afterwards[what]!(f, id);
    const sent = f.messages.length, before = await f.service.listEvidence(f.caller, id);
    await f.service.runRemindSigner(job);
    expect(f.messages).toHaveLength(sent);
    expect(await f.service.listEvidence(f.caller, id)).toEqual(before);
    expect(f.failures).toEqual([]);
  } finally { await f.db.close(); }
});

test('with a changed link key it sends nothing, and never makes a link', async () => {
  const f = await setup();
  try {
    const { id } = await f.ask([1]);
    const old = Buffer.from(f.linkKey), sent = f.token(0);
    f.advance(3 * DAY);
    f.linkKey.fill(7);
    expect(await f.turn()).toBe(0);
    expect(await f.turn()).toBe(0);
    expect(f.warnings).toEqual(['reminder_link_key_changed']);
    expect(await f.events(id)).toEqual([]);
    // The link that the person has is still the one that counts, and with the right key everything goes on.
    await f.open(id, sent);
    old.copy(f.linkKey);
    f.advance(DAY);
    expect(await f.turn()).toBe(1);
  } finally { await f.db.close(); }
});

test('an invitation that was never accepted is not followed by a reminder', async () => {
  const f = await setup();
  try {
    const { id } = await f.create([1], true, undefined, { remindEveryDays: 3 });
    const [job] = await f.claim();
    f.failMail();
    await expect(f.service.runInviteSigner(job!)).rejects.toThrow();
    f.advance(5 * DAY);
    expect(await f.turn()).toBe(0);
    await f.service.changeReminders(f.caller, id, 2);
    expect(await f.state(id)).toEqual({ everyDays: 2, sent: 0, nextAt: null });
    await f.service.runInviteSigner(job!);
    expect(await f.state(id)).toEqual({ everyDays: 2, sent: 0, nextAt: at(7) });
  } finally { await f.db.close(); }
});

test('leaves room for invitations, waits a day for it and counts nothing in the meantime', async () => {
  const f = await setup(20);
  try {
    const used = async () => (await f.db.store.forAccount(f.caller.accountId, async () => (await admin('SELECT day::text,recipient=\'\' AS account,hits FROM esign.email_allowances WHERE day>=\'2026-01-04\' ORDER BY day,recipient')).rows));
    const admin = async (sql: string) => { const c = new pg.Client({ connectionString: f.db.adminUrl }); await c.connect(); try { return await c.query(sql); } finally { await c.end(); } };
    const { id } = await f.ask([1]);
    f.advance(3 * DAY);
    const others = (count: number, name: string) => f.db.store.forAccount(f.caller.accountId, tx => (tx as import('../../store/index.js').EmailAccountTx).reserveEmails(Array.from({ length: count }, (_, i) => name + i + '@example.com'), at(3), 20));
    await others(20, 'other');
    expect(await f.turn()).toBe(0);
    expect(f.failures).toEqual([]);
    expect(await f.state(id)).toEqual({ everyDays: 3, sent: 0, nextAt: at(4) });
    expect((await used()).filter(row => !row.account)).toHaveLength(20);
    // The next day there is room, until this address has 16.
    f.advance(DAY);
    const address = (count: number) => f.db.store.forAccount(f.caller.accountId, tx => (tx as import('../../store/index.js').EmailAccountTx).reserveEmails(Array(count).fill('signer0@example.com'), at(4), 1000));
    await address(16);
    expect(await f.turn()).toBe(0);
    await address(4);
    f.advance(DAY);
    expect(await f.turn()).toBe(1);
    expect((await used()).at(-1)).toMatchObject({ day: '2026-01-06', hits: 1 });
  } finally { await f.db.close(); }
});

test('reminders use at most half of the daily allowance, and the other half is there for invitations', async () => {
  const f = await setup(20);
  try {
    for (let n = 0; n < 9; n++) await f.create([1, 1], true, undefined, { remindEveryDays: 2 });
    await f.invite();
    f.advance(2 * DAY);
    expect(await f.turn()).toBe(10);
    for (let n = 0; n < 5; n++) await f.create([1, 1]);
    await expect(f.create([1])).rejects.toMatchObject({ code: 'email_limit' });
    // The others wait for the next day.
    f.advance(DAY);
    expect(await f.turn()).toBe(8);
  } finally { await f.db.close(); }
});

test('the sixteenth email of an address may still be a reminder', async () => {
  const f = await setup();
  try {
    await f.ask([1]);
    f.advance(3 * DAY);
    await f.db.store.forAccount(f.caller.accountId, tx => (tx as import('../../store/index.js').EmailAccountTx).reserveEmails(Array(15).fill('Signer0@example.com'), at(3), 1000));
    expect(await f.turn()).toBe(1);
  } finally { await f.db.close(); }
});

test('what the mail server refuses is tried again a day later', async () => {
  const f = await setup();
  try {
    const { id } = await f.ask([1]);
    f.advance(3 * DAY);
    f.failMail();
    await f.turn();
    expect([await f.events(id), await f.state(id), f.warnings]).toEqual([[], { everyDays: 3, sent: 0, nextAt: at(4) }, ['reminder_not_accepted']]);
    f.advance(DAY);
    expect(await f.turn()).toBe(1);
    expect(new Set(f.reminders().map(message => message.messageId)).size).toBe(1);
    expect(await f.events(id)).toHaveLength(1);
  } finally { await f.db.close(); }
});

test('after a crash between the email and the database it comes once more, a day later, and never at once', async () => {
  const f = await setup();
  try {
    const { id } = await f.ask([1]);
    f.advance(3 * DAY);
    const job = await f.held();
    f.failEvidence('reminded');
    await expect(f.service.runRemindSigner(job)).rejects.toThrow('Evidence failed');
    expect(f.reminders()).toHaveLength(1);
    // The worker tries the same job again.
    await f.service.runRemindSigner(job);
    expect(await f.turn()).toBe(0);
    expect(f.reminders()).toHaveLength(1);
    f.advance(DAY);
    expect(await f.turn()).toBe(1);
    expect(f.reminders()[1]!.messageId).toBe(f.reminders()[0]!.messageId);
    f.advance(DAY);
    expect(await f.turn()).toBe(0);
    expect(await f.events(id)).toHaveLength(1);
  } finally { await f.db.close(); }
});

it.skipIf(!databaseUrl).each([[1, [1, 2, 3, 4, 5, 6]], [10, [10, 11, 21, 31, 41, 51]]])('a mail server that sends every email and always says that it failed gives one email too many at most, every %i days', async (everyDays, days) => {
  const f = await setup();
  try {
    const { id } = await f.ask([1], everyDays);
    f.blockMail(async () => { throw new Error('The answer was lost'); });
    const arrived: number[] = [];
    expect(await f.state(id)).not.toHaveProperty('undelivered');
    for (let day = 1; day <= 88; day++) { f.advance(DAY); if (await f.turn()) arrived.push(day); }
    expect(arrived).toEqual(days);
    // The sender is told, because nobody else would be.
    expect(await f.state(id)).toEqual({ everyDays, sent: 0, nextAt: null, undelivered: 1 });
    // Starting again or new links give no more either.
    f.blockMail();
    await f.service.changeReminders(f.caller, id, 2);
    expect(await f.state(id)).toMatchObject({ nextAt: null });
  } finally { await f.db.close(); }
});

test('days without room in the limits do not count as tries', async () => {
  const f = await setup(1);
  try {
    const { id } = await f.ask([1]);
    for (let day = 1; day <= 20; day++) { f.advance(DAY); expect(await f.turn()).toBe(0); }
    expect(await f.state(id)).toEqual({ everyDays: 3, sent: 0, nextAt: at(21) });
  } finally { await f.db.close(); }
});

test('an account that uses its allowance up every day before the hour of the reminder still reminds people, and the log says that one waited', async () => {
  const f = await setup(20);
  try {
    f.advance(18 * HOUR);
    const { id } = await f.ask([1]);
    f.advance(3 * DAY);
    const spend = (day: number, count = 20) => f.db.store.forAccount(f.caller.accountId, tx => (tx as import('../../store/index.js').EmailAccountTx).reserveEmails(Array.from({ length: count }, (_, i) => 'other' + i + '@example.com'), at(day, 17), 20));
    await spend(3);
    expect(await f.turn()).toBe(0);
    expect(f.warnings).toEqual(['reminder_waits_for_email_allowance']);
    expect(f.warningFields).toEqual([{ requestId: id }]);
    // At midnight the new allowance begins.
    expect(await f.state(id)).toEqual({ everyDays: 3, sent: 0, nextAt: at(4) });
    f.advance(6 * HOUR);
    expect(await f.turn()).toBe(1);
    await spend(4, 19);
    f.advance(3 * DAY);
    expect(await f.turn()).toBe(1);
    expect(await f.state(id)).toMatchObject({ sent: 2 });
  } finally { await f.db.close(); }
});

test('the end of a request and new links leave no plan behind, for anybody', async () => {
  const f = await setup();
  try {
    for (const end of ['void', 'decline', 'expire', 'stop', 'resend', 'sign']) {
      const before = f.messages.length, { id } = await f.ask([1, 1]);
      const plans = async () => { const r = (await f.db.store.forAccount(f.caller.accountId, tx => tx.getRequest(id)))!; return [r.remindAt, ...r.signerSecrets.map(secret => secret.reminder?.nextAt)]; };
      expect((await plans()).every(Boolean)).toBe(true);
      if (end === 'void') await f.service.voidRequest(f.caller, id, 'Over', origin);
      if (end === 'decline') await f.service.decline(id, f.token(before), {}, origin);
      if (end === 'expire') { f.advance(91 * DAY); await f.service.expireDue(10); }
      if (end === 'stop') await f.service.changeReminders(f.caller, id, null);
      if (end === 'resend') { f.advance(HOUR); await f.service.resendRequest(f.caller, id, origin); }
      if (end === 'sign') for (const person of [0, 1]) await f.sign(id, f.token(before + person));
      expect(await plans(), end).toEqual([undefined, null, null]);
      if (end === 'resend') await f.service.voidRequest(f.caller, id, 'Over', origin);
    }
  } finally { await f.db.close(); }
});

test('one that is on its way when new links go out is not counted for them', async () => {
  const f = await setup();
  try {
    const { id } = await f.ask([1]);
    f.advance(3 * DAY);
    const job = await f.held();
    f.blockMail(async () => { f.blockMail(); await f.service.resendRequest(f.caller, id, origin); });
    await f.service.runRemindSigner(job);
    expect(f.reminders()).toHaveLength(1);
    expect([await f.events(id), await f.state(id)]).toEqual([[], { everyDays: 3, sent: 0, nextAt: null }]);
  } finally { await f.db.close(); }
});

test('a job that failed for good does not hold the next reminder up', async () => {
  const f = await setup();
  const admin = new pg.Client({ connectionString: f.db.adminUrl });
  await admin.connect();
  try {
    const { id } = await f.ask([1]);
    await admin.query("INSERT INTO esign.jobs(account_id,id,data,due,failed) VALUES($1,'old',$2,now(),true)", [f.caller.accountId, { kind: 'remind_signer', accountId: f.caller.accountId, requestId: id }]);
    f.advance(3 * DAY);
    expect(await f.turn()).toBe(1);
  } finally { await admin.end(); await f.db.close(); }
});

test('two workers with the same reminder send it once', async () => {
  const f = await setup();
  try {
    await f.ask([1]);
    f.advance(3 * DAY);
    const job = await f.held();
    f.blockMail(async () => { f.blockMail(); await f.service.runRemindSigner(job); });
    await f.service.runRemindSigner(job);
    expect(f.reminders()).toHaveLength(1);
  } finally { await f.db.close(); }
});

test('one that is on its way when the last person signs adds nothing to a finished record', async () => {
  const f = await setup();
  try {
    const { id } = await f.ask([1]);
    f.advance(3 * DAY);
    const job = await f.held();
    f.blockMail(async () => { f.blockMail(); await f.sign(id, f.token(0)); await f.finalise(id); });
    await f.service.runRemindSigner(job);
    const events = (await f.service.listEvidence(f.caller, id)).map(event => event.type);
    expect(events.at(-1)).toBe('completed');
    expect(events).not.toContain('reminded');
    expect(await f.service.getRequest(f.caller, id)).toMatchObject({ status: 'completed', reminders: { everyDays: 3, nextAt: null } });
  } finally { await f.db.close(); }
});

test('one that is on its way when reminders are stopped is recorded, and no other follows', async () => {
  const f = await setup();
  try {
    const { id } = await f.ask([1]);
    f.advance(3 * DAY);
    const job = await f.held();
    f.blockMail(async () => { f.blockMail(); await f.service.changeReminders(f.caller, id, null); });
    await f.service.runRemindSigner(job);
    expect(await f.events(id)).toHaveLength(1);
    f.advance(30 * DAY);
    expect(await f.turn()).toBe(0);
    expect(await f.service.changeReminders(f.caller, id, 1)).toMatchObject({ reminders: { sent: 1 } });
  } finally { await f.db.close(); }
});

test('each part of a waiting reminder has to fit, also when all the others do', async () => {
  const f = await setup();
  try {
    await f.ask([1]);
    f.advance(3 * DAY);
    const job = await f.held();
    for (const wrong of [{ number: 2 }, { linkGeneration: 2 }, { dueAt: at(2) }]) await f.service.runRemindSigner({ ...job, ...wrong });
    expect(f.reminders()).toEqual([]);
    await f.service.runRemindSigner(job);
    expect(f.reminders()).toHaveLength(1);
  } finally { await f.db.close(); }
});

test('links that the operator replaced are reminded of only after their own email', async () => {
  const f = await setup();
  try {
    const { id } = await f.ask([1]);
    f.linkKey.fill(7);
    await f.db.store.reissueLinks(f.linkKey, at(0), realIds);
    expect(await f.state(id)).toEqual({ everyDays: 3, sent: 0, nextAt: null });
    f.advance(4 * DAY);
    expect(await f.turn()).toBe(0);
    await f.invite();
    expect(await f.state(id)).toEqual({ everyDays: 3, sent: 0, nextAt: at(7) });
  } finally { await f.db.close(); }
});

test('while one waits in the queue, looking again adds no second one', async () => {
  const f = await setup();
  try {
    await f.ask([1]);
    f.advance(3 * DAY);
    expect([await f.service.remindDue(100), await f.service.remindDue(100)]).toEqual([1, 0]);
  } finally { await f.db.close(); }
});

test('a request without the setting says and stores nothing about it, until somebody asks for reminders', async () => {
  const f = await setup();
  try {
    for (const remindEveryDays of [undefined, null]) {
      const request = await f.create([1], true, undefined, { title: 'Plain', remindEveryDays });
      await f.invite();
      const answers = [request, await f.service.getRequest(f.caller, request.id), (await f.service.listRequests(f.caller, { limit: 25 })).data[0]!, await f.service.changeReminders(f.caller, request.id, null)];
      for (const answer of answers) expect(answer).not.toHaveProperty('reminders');
      const stored = await f.db.store.forAccount(f.caller.accountId, tx => tx.getRequest(request.id));
      expect(JSON.stringify(stored)).not.toMatch(/remind/i);
    }
    f.advance(4 * DAY);
    expect(await f.turn()).toBe(0);
    const { id } = (await f.service.listRequests(f.caller, { limit: 1 })).data[0]!;
    expect((await f.service.changeReminders(f.caller, id, 3)).reminders).toEqual({ everyDays: 3, sent: 0, nextAt: at(7) });
    f.advance(3 * DAY);
    expect(await f.turn()).toBe(1);
  } finally { await f.db.close(); }
});
