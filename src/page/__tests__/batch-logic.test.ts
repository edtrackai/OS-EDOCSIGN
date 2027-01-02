import { expect, it } from 'vitest';
import type { OfficeBatchRow } from '../../contract/index.js';
import { batchText, countStates, daysText, emailsText, emptyTable, failedTable, fieldsOf, findColumns, listTable, missingChoice, printed, problemsOf, rowsFor, sendAgain, shortText, wayOf } from '../client/batch-logic.js';
import { readTable } from '../client/table.js';

const template = { roles: [{ key: 'landlord', label: 'Landlord', order: 2 }, { key: 'tenant', label: 'Tenant', order: 1 }],
  blanks: [{ key: 'start', label: 'First day', kind: 'date' as const, required: true, size: 11, boxes: [] }, { key: 'rent', label: 'Rent', kind: 'money' as const, symbol: '£', required: true, size: 11, boxes: [] }, { key: 'note', label: 'Note', kind: 'lines' as const, required: false, size: 11, boxes: [] }] };
const fields = fieldsOf(template);
const sheet = (...lines: string[]) => readTable(['Name,Email,From,Rent,Note', ...lines].join('\n'));
const choices = { 'name:tenant': { column: 0 }, 'email:tenant': { column: 1 }, 'name:landlord': { same: 'Lena Landlord' }, 'email:landlord': { same: 'lena@example.com' }, 'blank:start': { column: 2 }, 'blank:rent': { column: 3 }, 'blank:note': { column: 4 } };

it('finds every column of its own empty table, and never guesses between two', () => {
  expect(fields.map(({ label }) => label)).toEqual(['Tenant: full name', 'Tenant: email address', 'Landlord: full name', 'Landlord: email address', 'First day', 'Rent', 'Note']);
  const [names] = emptyTable(fields).slice(1).split('\r\n'), { columns } = readTable(names + '\r\n' + 'a,b,c,d,e,f,g');
  expect(Object.values(findColumns(fields, columns))).toEqual([0, 1, 2, 3, 4, 5, 6].map(column => ({ column })));
  // With two roles a column "Name" can be either.
  expect(findColumns(fields, ['Name', 'E-mail', ' RENT ', 'First day', 'first-day'])).toEqual({ 'name:tenant': {}, 'email:tenant': {}, 'name:landlord': {}, 'email:landlord': {}, 'blank:start': {}, 'blank:rent': { column: 2 }, 'blank:note': { empty: true } });
  expect(findColumns(fieldsOf({ roles: [template.roles[1]!] }), ['E-mail', 'Name'])).toEqual({ 'name:tenant': { column: 1 }, 'email:tenant': { column: 0 } });
});

it('asks how dates and amounts are written when nothing proves it, and not otherwise', () => {
  const open = sheet('Ada,ada@example.com,03/02/2027,"1,250",'), proven = sheet('Ada,ada@example.com,25/02/2027,"1,250.50",', 'Bob,bob@example.com,03/02/2027,900,');
  expect(missingChoice(fields, choices, open.rows)).toMatchObject({ field: { id: 'blank:start' }, way: true });
  expect(missingChoice(fields, { ...choices, 'blank:start': { column: 2, way: 'mdy' } }, open.rows)).toMatchObject({ field: { id: 'blank:rent' }, way: true });
  expect(missingChoice(fields, choices, proven.rows)).toBeUndefined();
  // The choice of the person does not count against a cell that proves the other way.
  expect(rowsFor(fields, { ...choices, 'blank:start': { column: 2, way: 'mdy' } }, proven.rows).rows.map(({ values }) => values)).toEqual([{ start: '2027-02-25', rent: '1250.50' }, { start: '2027-02-03', rent: '900' }]);
  expect(wayOf(fields[4]!, { column: 2 }, sheet('A,a@example.com,25/02/2027,1,', 'B,b@example.com,02/25/2027,1,').rows)).toBe('mixed');
  expect(missingChoice(fields, { ...choices, 'name:landlord': { same: ' ' } }, proven.rows)).toMatchObject({ field: { id: 'name:landlord' }, same: true });
  expect(missingChoice(fields, { ...choices, 'name:tenant': {} }, proven.rows)).toMatchObject({ field: { id: 'name:tenant' } });
});

it('does not guess the amount that is the same for everybody either', () => {
  const { rows } = sheet('Ada,ada@example.com,2027-02-25,1,'), same = (text: string, way?: string) => ({ ...choices, 'blank:rent': { same: text, way } });
  const rent = (given: ReturnType<typeof same>) => rowsFor(fields, given, rows).rows[0]!.values!.rent;
  expect(missingChoice(fields, same('1,250'), rows)).toMatchObject({ field: { id: 'blank:rent' }, way: true });
  expect([rent(same('1,250', 'point')), rent(same('1.250', 'comma')), rent(same('1.250,50')), rent(same('1,250.50')), rent(same('950'))]).toEqual(['1250', '1250', '1250.50', '1250.50', '950']);
  expect(missingChoice(fields, same('1.250,50'), rows)).toBeUndefined();
});

it('shows a date and an amount as the service prints them', () => {
  const money = (value: string, symbol?: string) => printed({ kind: 'money', symbol }, value);
  expect([money('1250.5', '£'), money('1000', 'kr'), money('1234567.00'), money('0.10', '€'), printed({ kind: 'date' }, '2027-02-03')]).toEqual(['£1,250.50', 'kr 1,000', '1,234,567.00', '€0.10', '3 February 2027']);
});

it('makes the rows for the service, and names every problem once with the number of the spreadsheet', () => {
  const { rows } = sheet('"Ada\nSigner",ada@example.com,2027-02-25,£950,"Two\nlines"', '', 'Bob,bob@,2027-02-30,€950,', 'Ada Signer,ada@example.com,2027-02-25,950,"Two\nlines"');
  const made = rowsFor(fields, choices, rows);
  expect(made.numbers).toEqual([2, 4, 5]);
  expect(made.rows[0]).toEqual({ people: [{ role: 'tenant', name: 'Ada Signer', email: 'ada@example.com' }, { role: 'landlord', name: 'Lena Landlord', email: 'lena@example.com' }], values: { start: '2027-02-25', rent: '950', note: 'Two\nlines' } });
  const found = problemsOf([{ path: 'rows.1.people.0.email', message: 'Invalid email address' }, { path: 'rows.1.values.rent', message: 'Write 1250.50' }, { path: 'rows.2', message: 'The same row is there already, as rows.0' }, { path: 'rows', message: 'Too many days' }], made.numbers, fields, made.problems);
  expect(found.map(({ row, text }) => [row, text.slice(0, 34).trim()])).toEqual([[0, 'Too many days'], [4, 'First day: This is not a date that'], [4, 'Rent: The document has £ here, and'], [4, 'Tenant: email address: This is not'], [5, 'This is the same as row 2. Nobody']]);
  expect(rowsFor(fields, choices, rows, new Set([4])).numbers).toEqual([2, 5]);
});

it('reads a large table without making anybody wait', () => {
  const wide = fieldsOf({ roles: [template.roles[1]!], blanks: Array.from({ length: 48 }, (_, n) => ({ ...template.blanks[n % 2]!, key: 'k' + n })) });
  const rows = Array.from({ length: 500 }, (_, n) => ({ row: n + 2, cells: ['Ada ' + n, 'ada@example.com', '25/02/2027', '1,250.50'] }));
  const wanted = Object.fromEntries(wide.map((field, n) => [field.id, { column: n < 2 ? n : 2 + n % 2 }])), start = Date.now();
  expect(rowsFor(wide, wanted, rows).rows[499]!.values).toMatchObject({ k0: '2027-02-25', k47: '1250.50' });
  // Each column was read again for every row, which took more than 20 seconds.
  expect(Date.now() - start).toBeLessThan(3000);
});

it('says in words when everything goes out and where it stands', () => {
  const day = (rows: number) => ({ rows, emails: rows });
  expect(daysText([day(1)], '05:00')).toBe('1 document goes out today.');
  expect(daysText([day(150), day(150)], '05:00')).toMatch(/^150 documents go out today\. 150 more go out after 05:00\. /);
  expect(daysText([day(0), day(16), day(16), day(3)], '05:00')).toMatch(/^Nothing goes out today, .* 16 more go out after 05:00, and the other 19 on the 2 days after that\. /);
  expect(emailsText([day(1)], 1, false)).toBe('1 person gets an email today.');
  expect(emailsText([{ rows: 25, emails: 50 }, day(30)], 80, true)).toMatch(/^80 people get an email: 50 today and 30 later\. Whoever signs after /);
  expect(emailsText([day(0), day(80)], 76, false)).toBe('76 people get 80 emails, one for each document, all later.');
  const row = (more: Partial<OfficeBatchRow>): OfficeBatchRow => ({ row: 1, status: 'sent', requestId: 'req', requestStatus: 'in_progress', reason: null, names: ['=Ada'], signed: 0, undelivered: false, sentBefore: null, content: null, ...more });
  const rows = [row({}), row({ requestStatus: 'completed' }), row({ undelivered: true }), row({ status: 'waiting', requestStatus: null }), row({ status: 'failed', requestStatus: null, requestId: null, reason: 'erased' }), row({ requestStatus: null }),
    row({ row: 7, status: 'failed', requestId: null, requestStatus: null, reason: 'invalid_request', content: { people: [{ role: 'tenant', name: 'Ada', email: '+ada@example.com' }], values: { rent: '950.00' } } as never })];
  expect(countStates(rows, true).slice(0, 2)).toEqual([{ state: 'waiting', count: 1 }, { state: 'unsent', count: 2 }]);
  // Once it does not send any more, nothing waits for its turn.
  expect(countStates(rows, false)).toEqual([['unsent', 3], ['undelivered', 1], ['in_progress', 1], ['completed', 1], ['deleted', 1]].map(([state, count]) => ({ state, count })));
  expect(sendAgain(rows)).toBe(3);
  const batch = (status: 'running' | 'stopped' | 'finished', reason?: 'email_limit' | 'storage_limit') => ({ status, waiting: reason ? { reason, since: 'a', until: 'b' } : null });
  expect([shortText(batch('running'), rows), shortText(batch('running', 'email_limit'), rows), shortText(batch('stopped'), rows), shortText(batch('finished'), rows), shortText(batch('finished'), [row({})]), shortText(batch('finished'), [row({ requestStatus: 'completed' })])]).toEqual(
    ['The documents are going out now.', 'Waiting until tomorrow, because the emails for today are used up.', 'Stopped. 4 of 7 documents went out.', 'Finished, but 3 documents did not go out.', 'All documents were sent.', 'Everybody has signed.']);
  // A name that a spreadsheet would run as a formula is not one.
  expect(listTable(rows)).toContain('"\'=Ada"');
  const again = readTable(failedTable(rows, fields));
  expect([again.rows, Object.values(findColumns(fields, again.columns))[5]]).toEqual([[{ row: 2, cells: ['Ada', '+ada@example.com', '', '', '', '950.00', ''] }], { column: 5 }]);
  expect(batchText({ status: 'stopped', waiting: null, stoppedFor: 'key_ended' }, String)).toMatch(/^Stopped by the service\. The connection/);
  expect(batchText({ status: 'running', waiting: { reason: 'email_limit', since: 'a', until: 'b' }, stoppedFor: null }, String)).toBe('The emails for the day are used up. It is tried again after b.');
});

it('has a column for the language only when there is more than one, and takes its code or its name', () => {
  const languages = [{ code: 'en-GB', name: 'English' }, { code: 'pl', name: 'Polski' }, { code: 'ro', name: 'Română' }], one = { roles: [template.roles[1]!] }, more = fieldsOf(one, languages);
  expect([fieldsOf(one).length, fieldsOf(template, languages).filter(({ kind }) => kind === 'language').map(({ label }) => label)]).toEqual([2, ['Tenant: language', 'Landlord: language']]);
  const cells = ['pl', ' POLSKI ', 'Polish', 'Romana', 'română', 'English', 'en-gb', '', 'Klingon'], { columns, rows } = readTable('Name,Email,Language\n' + cells.map((cell, n) => `Ada ${n},a${n}@example.com,${cell}`).join('\n')), found = findColumns(more, columns);
  expect(found).toMatchObject({ 'language:tenant': { column: 2 } });
  expect(findColumns(more, ['Name', 'Email'])).toMatchObject({ 'language:tenant': { empty: true } });
  const made = rowsFor(more, found, rows);
  expect(made.rows.slice(0, 8).map(({ people }) => people[0]!.language)).toEqual(['pl', 'pl', 'pl', 'ro', 'ro', 'en-GB', 'en-GB', undefined]);
  expect(problemsOf([{ path: 'rows.8.people.0.language', message: 'No such language' }], made.numbers, more, made.problems)).toEqual([{ row: 10, text: 'Tenant: language: Write one of English, Polish, Romanian (“Klingon”)' }]);
  expect(problemsOf([{ path: 'rows.0.people.0.language', message: 'This language is not switched on' }], made.numbers, more)).toEqual([{ row: 2, text: 'Tenant: language: This language is not switched on' }]);
  expect(failedTable([{ status: 'failed', content: made.rows[0] }] as never, more)).toContain('"a0@example.com","pl"');
});
