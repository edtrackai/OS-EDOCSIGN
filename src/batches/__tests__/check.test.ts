import { expect, it } from 'vitest';
import { madeLanguages } from '../../languages/__tests__/made.js';
import { createPdfEngine } from '../../pdf/index.js';
import { LIMITS, OfficeTemplateSchema, type EmailsUsed } from '../../contract/index.js';
import { BATCH_LIMITS, checkRows, emailShares, planEmails, rowContent, storageNeeded } from '../check.js';

const pdf = createPdfEngine(), pages = [{ widthPt: 595, heightPt: 842 }];
const box = (y: number, width = 200) => ({ page: 1, x: 50, y, width, height: 20 });
const made = OfficeTemplateSchema.parse({
  name: 'Letter', documentId: 'doc_' + 'a'.repeat(26), title: 'Yearly letter',
  roles: [{ key: 'tenant', label: 'Tenant', order: 1 }, { key: 'landlord', label: 'Landlord', order: 2 }],
  placement: { mode: 'fields', fields: [{ ...box(600), height: 40, signer: 'tenant', type: 'signature' }, { ...box(660, 80), signer: 'tenant', type: 'name' }, { ...box(700), height: 40, signer: 'landlord', type: 'signature' }] },
  blanks: [{ key: 'address', label: 'Address', kind: 'text', boxes: [box(100)] }, { key: 'start', label: 'First day', kind: 'date', boxes: [box(140)] }, { key: 'rent', label: 'Rent', kind: 'money', symbol: '£', boxes: [box(180)] }, { key: 'note', label: 'Note', kind: 'text', required: false, boxes: [box(220)] }],
});
const row = (n: number, values: object = {}, tenant: object = {}) => ({
  people: [{ role: 'tenant', name: 'Tenant ' + n, email: `tenant${n}@example.com`, ...tenant }, { role: 'landlord', name: 'Lena Lord', email: 'Lena@example.com' }],
  values: { address: n + ' Main Street', start: '2027-02-01', rent: '950.00', ...values }, metadata: {} });
const check = (rows: unknown[], template: Pick<typeof made, 'roles' | 'blanks' | 'placement'> = made) => checkRows({ made: template as never, pages, rows, pdf });

it('finds every mistake of every row before anything is sent, and says where it is', async () => {
  const good = row(1, { note: ' ' });
  const rows = [good, row(2, {}, { email: 'not an address' }), row(3, { start: '01/02/2027', rent: '' }), row(4, { address: 'A very long street name '.repeat(5) }), row(5, {}, { name: 'W'.repeat(190) }), row(6, {}, { name: '\u3164' }),
    { ...row(7), people: [row(7).people[0]] }, { ...row(8), people: [...row(8).people, { role: 'guest', name: 'Gus', email: 'g@example.com' }] }, { ...row(9), people: [row(9).people[0], row(9).people[0], row(9).people[1]] }, row(10, { pets: 'yes' }), { ...row(11), extra: 1 }, null, row(13)];
  const { right, wrong, issues, issueCount, repeated } = await check(rows);
  expect(wrong).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  expect(issues.map(({ path }) => path)).toEqual(['rows.1.people.0.email', 'rows.2.values.start', 'rows.2.values.rent', 'rows.3.values.address', 'rows.4.people.0.name', 'rows.5.people.0.name', 'rows.6.people', 'rows.7.people.2.role', 'rows.8.people.1.role', 'rows.9.values.pets', 'rows.10', 'rows.11']);
  expect(issueCount).toBe(issues.length);
  expect(issues.every(({ message }) => message.length > 10)).toBe(true);
  expect(right.map(({ index }) => index)).toEqual([0, 12]);
  // As it will be printed, without what was left empty.
  expect(right[0]!.row.values).toEqual({ address: '1 Main Street', start: '2027-02-01', rent: '950.00' });
  expect(repeated).toEqual([{ email: 'lena@example.com', rows: 2 }]);
  // The same mistakes in the same rows one by one, as when each document was made by itself.
  for (const [index, each] of rows.entries()) expect((await check([each])).issues.map(({ path }) => path.replace(/^rows\.0/, 'rows.' + index))).toEqual(issues.filter(({ path }) => path.split('.')[1] === String(index)).map(({ path }) => path));
});

it('refuses the same row twice, also when it is written a little differently', async () => {
  const again = row(1, { address: ' 1 Main Street ', note: '' }, { email: 'TENANT1@example.com' });
  again.people.reverse();
  const { issues, right } = await check([row(1), row(2), again, { ...row(1), metadata: { flat: '2' } }]);
  expect(issues).toEqual([{ path: 'rows.2', message: 'The same row is there already, as rows.0' }]);
  // Software that says it is for another flat means it.
  expect(right.map(({ index }) => index)).toEqual([0, 1, 3]);
  expect(rowContent(right[0]!.row)).toBe(rowContent(right[2]!.row));
  expect(rowContent(right[0]!.row)).not.toBe(rowContent(right[1]!.row));
});

it('takes the languages that are switched on, and sees the same letter in another language as the same', async () => {
  const say = (n: number, language: unknown) => row(n, {}, { language }), rows = [say(1, 'pl'), say(2, 'en-GB'), say(3, 'ro'), say(4, 'Polish'), say(1, 'en-GB')];
  const found = await checkRows({ made: made as never, pages, rows, pdf, languages: madeLanguages('pl') });
  expect(found.issues).toEqual([{ path: 'rows.2.people.0.language', message: 'This language is not switched on. Available: en-GB, pl' }, { path: 'rows.3.people.0.language', message: expect.stringContaining('code of a language') }, { path: 'rows.4', message: 'The same row is there already, as rows.0' }]);
  expect(found.right.map(({ row }) => row.people[0]!.language)).toEqual(['pl', 'en-GB']);
  expect((await check([say(1, 'pl')])).issues).toEqual([{ path: 'rows.0.people.0.language', message: 'This language is not switched on. Available: en-GB' }]);
});

it('works for a template without boxes and blanks, and for one page at the end', async () => {
  const plain = { roles: made.roles, placement: { mode: 'signature_page' as const } };
  const { issues, right } = await check([{ people: row(1).people }, { ...row(2), values: {} }, row(3), { people: row(4, {}, { name: 'W'.repeat(200) }).people }], plain as never);
  expect(issues.map(({ path }) => path)).toEqual(['rows.2.values.address', 'rows.2.values.start', 'rows.2.values.rent', 'rows.3.people.0.name']);
  expect(right.map(each => each.row.values)).toEqual([undefined, undefined]);
});

it('takes 1 to 500 rows, names the first mistakes and counts all, and lets others work in between', async () => {
  for (const rows of [[], Array(501).fill(row(1))]) await expect(check(rows)).rejects.toMatchObject({ code: 'invalid_request', issues: [{ path: 'rows' }] });
  const { issues, issueCount, wrong } = await check(Array.from({ length: 500 }, (_, n) => row(n, { rent: 'x', start: 'x' })));
  expect([issues.length, issueCount, wrong.length]).toEqual([BATCH_LIMITS.issues, 1000, 500]);
  // Long texts take a while to lay out. Meanwhile something else gets its turn again and again.
  const long = { roles: made.roles, placement: { mode: 'signature_page' as const }, blanks: [{ ...made.blanks![0]!, kind: 'lines' as const, size: 6, boxes: [{ page: 1, x: 10, y: 10, width: 570, height: 800 }] }] };
  let longest = 0, last = performance.now(), done = false;
  const other = (async () => { while (!done) { await new Promise(setImmediate); longest = Math.max(longest, performance.now() - last); last = performance.now(); } })();
  const start = performance.now();
  expect((await check(Array.from({ length: 500 }, (_, n) => ({ ...row(n), values: { address: n + ' ' + 'word and more '.repeat(600) } })), long as never)).right).toHaveLength(500);
  const all = performance.now() - start;
  done = true; await other;
  expect(longest).toBeLessThan(Math.max(all / 4, 30));
}, 60_000);

const unused: EmailsUsed = { account: 0, batches: 0, reminders: 0, addresses: new Map() };
const people = (rows: number, ...same: string[]) => Array.from({ length: rows }, (_, n) => [`t${n}@example.com`, ...same]);
const days = (plan: ReturnType<typeof planEmails>) => plan.refused ? plan : plan.days.map(({ rows }) => rows);

it('says on which day the rows go out, as worked out by hand', () => {
  expect(days(planEmails(people(300), 1000, unused))).toEqual([300]);
  // 500 of 1,000 a day are for batches.
  expect(days(planEmails(people(500, 'x@example.com').map(([email], n) => [email!, `l${n}@example.com`]), 1000, unused))).toEqual([250, 250]);
  // An allowance of 400, of which others used 200 today. Batches may have 200.
  expect(days(planEmails(people(300), 400, { ...unused, account: 200 }))).toEqual([200, 100]);
  expect(days(planEmails(people(300), 400, { ...unused, account: 250 }))).toEqual([150, 150]);
  // Reminders took their half, so a quarter is left for batches today.
  expect(days(planEmails(people(300), 400, { ...unused, account: 200, reminders: 200 }))).toEqual([100, 200]);
  expect(days(planEmails(people(3), 400, { ...unused, account: 400 }))).toEqual([0, 3]);
  // The landlord signs all 80 letters, and may get 16 a day from batches.
  expect(days(planEmails(people(80, 'Lena@example.com'), 1000, unused))).toEqual([16, 16, 16, 16, 16]);
  expect(days(planEmails(people(20, 'lena@example.com'), 1000, { ...unused, addresses: new Map([['lena@example.com', 15]]) }))).toEqual([1, 16, 3]);
  expect(planEmails(people(113, 'lena@example.com'), 1000, unused)).toEqual({ refused: 'days', needed: 8 });
  expect(days(planEmails(people(112, 'lena@example.com'), 1000, unused))).toHaveLength(7);
  // These can never go out.
  for (const limit of [0, 1]) expect(planEmails(people(1), limit, unused)).toEqual({ refused: 'allowance', row: 0 });
  expect(planEmails([['a@example.com'], ['a@example.com', 'b@example.com', 'c@example.com']], 4, unused)).toEqual({ refused: 'allowance', row: 1 });
  expect(planEmails([Array(17).fill('a@example.com')], 1000, unused)).toEqual({ refused: 'address', row: 0 });
});

it('never plans more for a day than is allowed, and never waits without a reason', () => {
  let seed = 11;
  const roll = (sides: number) => { seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0; return Math.floor(seed / 2 ** 32 * sides); };
  let several = 0;
  for (let n = 0; n < 1500; n++) {
    const limit = 2 + roll(60), names = 1 + roll(40), rows = Array.from({ length: 1 + roll(60) }, () => Array.from({ length: 1 + roll(3) }, () => `p${roll(names)}@example.com`));
    const batches = roll(Math.floor(limit / 2) + 1), reminders = roll(Math.min(Math.floor(limit / 2), Math.floor(limit * 3 / 4) - batches) + 1), used = { batches, reminders, account: Math.min(limit, batches + reminders + roll(10)), addresses: new Map([['p0@example.com', roll(21)]]) };
    const plan = planEmails(rows, limit, used);
    if (plan.refused) continue;
    if (plan.days.length > 1) several++;
    expect(plan.days.reduce((sum, day) => sum + day.rows, 0)).toBe(rows.length);
    let next = 0;
    for (const [at, day] of plan.days.entries()) {
      // Counted again from the emails themselves, in the words of the rule.
      const before = at ? { batches: 0, reminders: 0, account: 0, p0: 0 } : { ...used, p0: used.addresses.get('p0@example.com')! };
      const allowed = (emails: string[]) => {
        const all = emails.length;
        return (before.batches + all) * 2 <= limit && (before.batches + before.reminders + all) * 4 <= limit * 3 && before.account + all <= limit &&
          [...new Set(emails)].every(email => emails.filter(each => each === email).length + (email === 'p0@example.com' ? before.p0 : 0) <= 16);
      };
      const sent = rows.slice(next, next + day.rows).flat();
      next += day.rows;
      if (day.rows) expect(allowed(sent)).toBe(true);
      expect(day.emails).toBe(sent.length);
      if (next < rows.length) expect(allowed([...sent, ...rows[next]!])).toBe(false);
    }
  }
  expect(several).toBeGreaterThan(200);
});

it('always leaves something for a single document of a person', () => {
  for (let limit = 1; limit < 3000; limit++) {
    const shares = emailShares(limit);
    expect(limit - Math.min(shares.together, shares.batches + shares.reminders)).toBeGreaterThanOrEqual(limit / 4);
    // And a batch that takes every day what it may leaves something for reminders, as soon as there is enough for both.
    if (limit >= 3) expect(shares.together - shares.batches).toBeGreaterThan(0);
  }
  expect(LIMITS.emailsPerRecipientPerDay - emailShares(1000).address).toBe(4);
});

it('knows how much room the documents take while they are signed', () => {
  // One document of 200 kB with two people: itself, 1 MiB for the finished files and 1.5 MiB for each signature.
  expect(storageNeeded({ rows: 1, signers: 2, pdfBytes: 200_000, filled: false })).toBe(200_000 + 1_048_576 + 3_145_728);
  expect(storageNeeded({ rows: 500, signers: 2, pdfBytes: 200_000, filled: true }) / 1024 ** 3).toBeCloseTo(2.14, 2);
});
