// What the screens for "Send to many" work out. Nothing here touches the page.
import { amountStyle, dateOrder, readAmount, readDate, writeTable } from './table.js';
import { orderOf, statusNames } from './office-logic.js';

/** Everything that a row of the table can say: the name and the address of each person, the language when the service has more than one, and the text of each blank. */
export function fieldsOf({ roles, blanks = [] }, languages = []) {
  return [...orderOf(roles).flatMap(({ key, label }) => [{ id: 'name:' + key, role: key, part: 'name', kind: 'name', label: label + ': full name', required: true },
    { id: 'email:' + key, role: key, part: 'email', kind: 'email', label: label + ': email address', required: true },
    ...(languages.length ? [{ id: 'language:' + key, role: key, part: 'language', kind: 'language', label: label + ': language', languages }] : [])]),
  ...blanks.map(({ key, label, kind, required, symbol }) => ({ id: 'blank:' + key, blank: key, kind, label, required, symbol }))];
}
/** A table with only the names of the columns. When it is filled in and given back, every column is found by itself. */
export const emptyTable = fields => writeTable([fields.map(field => field.label)]);

const plain = text => text.toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const usual = { name: ['full name', 'name'], email: ['email address', 'email', 'e mail', 'e mail address'], language: ['language'] };
/** The columns whose name leaves no doubt. Every other choice is made by the person. */
export function findColumns(fields, columns) {
  const names = columns.map(plain), alone = fields.filter(field => field.part === 'name').length === 1;
  return Object.fromEntries(fields.map(field => {
    for (const wanted of [plain(field.label), ...(field.part && alone ? usual[field.part] : [])]) {
      const at = names.indexOf(wanted);
      if (at >= 0) return [field.id, names.indexOf(wanted, at + 1) < 0 ? { column: at } : {}];
    }
    return [field.id, field.required ? {} : { empty: true }];
  }));
}

/** What a column of dates or amounts proves about the way it is written. Undefined for everything else. */
export function wayOf({ kind }, choice, rows) {
  if (choice.same !== undefined) return kind === 'money' ? amountStyle([choice.same]) : undefined;
  if (choice.column === undefined || (kind !== 'date' && kind !== 'money')) return undefined;
  const cells = rows.map(({ cells }) => cells[choice.column]).filter(cell => cell.trim());
  return kind === 'date' ? dateOrder(cells) : amountStyle(cells);
}
const written = { date: { dmy: 'The day comes first, as in 31/01/2027', mdy: 'The month comes first, as in 01/31/2027' }, money: { point: 'A point before the pennies, as in 1,250.50', comma: 'A comma before the pennies, as in 1.250,50' } };
export { written as ways };
/** The code of a language that somebody wrote as its code, by its own name or by its English one. */
function readLanguage(text, languages) {
  const named = new Intl.DisplayNames('en', { type: 'language' }), wanted = plain(text);
  const found = languages.find(({ code, name }) => [code, name, named.of(code)].some(each => plain(each) === wanted));
  return !text || found ? { value: found?.code ?? '' } : { problem: 'Write one of ' + languages.map(({ code }) => named.of(code.split('-')[0])).join(', ') };
}
/** How one cell is read, as the text that goes into the document or as a `problem`. An empty cell is an empty text. */
export function readCell({ kind, symbol, languages }, cell, way) {
  if (kind === 'lines') return { value: cell };
  const text = cell.replace(/\s+/g, ' ').trim();
  if (kind === 'language') return readLanguage(text, languages);
  if (!text || (kind !== 'date' && kind !== 'money')) return { value: text };
  return kind === 'date' ? readDate(text, way) : readAmount(text, way, symbol);
}

/** Exactly what the service prints in the document for a text that `readCell` gave. */
export function printed({ kind, symbol = '' }, value) {
  if (kind === 'date') return new Date(value + 'T12:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  if (kind !== 'money') return value;
  const [whole, part] = value.split('.');
  return symbol + (/\p{L}$/u.test(symbol) ? ' ' : '') + whole.replace(/\B(?=(?:\d{3})+$)/g, ',') + (part ? '.' + part.padEnd(2, '0') : '');
}

/** The first field that still needs a choice, with what to do. */
export function missingChoice(fields, choices, rows) {
  for (const field of fields) {
    const choice = choices[field.id] ?? {}, way = wayOf(field, choice, rows);
    if (choice.column === undefined && choice.same === undefined && !choice.empty) return { field, message: field.label + ': Choose the column that has it.' };
    if (choice.same !== undefined && !choice.same.trim()) return { field, same: true, message: field.label + ': Write what is the same for everybody.' };
    if (way === 'mixed') return { field, message: field.label + (field.kind === 'date' ? ': Some dates in this column have the day first and others the month.' : ': Some amounts in this column have a point before the pennies and others a comma.') + ' Write them all the same way in your spreadsheet.' };
    if (way === 'either' && !choice.way) return { field, way: true, message: field.label + (choice.same === undefined ? ': Say how they are written. Nothing in this column shows it.' : ': Say how the amount is written.') };
  }
  return undefined;
}
/**
 * The rows for the service, without the ones that are left out. `numbers` has the number of each in the spreadsheet.
 * A cell that cannot be read is a problem, and goes along as it is, so that the service names everything else in one go.
 */
export function rowsFor(fields, choices, rows, leftOut = new Set()) {
  const used = rows.filter(({ row }) => !leftOut.has(row)), problems = [], ways = new Map(fields.map(field => { const choice = choices[field.id], proof = wayOf(field, choice, rows); return [field.id, ['either', 'same'].includes(proof) ? choice.way ?? Object.keys(written[field.kind])[0] : proof]; }));
  const made = used.map(({ row, cells }) => {
    const people = new Map(), values = {};
    for (const field of fields) {
      const choice = choices[field.id];
      if (choice.empty) continue;
      const fixed = choice.same !== undefined, cell = fixed ? choice.same : cells[choice.column];
      const { value = cell, problem } = fixed && field.kind === 'date' ? { value: cell } : readCell(field, cell, ways.get(field.id));
      if (problem) problems.push({ row, field: field.id, text: field.label + ': ' + problem + (cell.trim() ? ' (“' + cell.trim().slice(0, 60) + '”)' : '') });
      if (field.part === 'language' && !value) continue;
      if (field.part) people.set(field.role, { ...people.get(field.role), role: field.role, [field.part]: value });
      else if (value) values[field.blank] = value;
    }
    return { people: [...people.values()], ...(Object.keys(values).length ? { values } : {}) };
  });
  return { rows: made, numbers: used.map(({ row }) => row), problems };
}

/** What is wrong, in the order of the spreadsheet and with its numbers. What the page found in a cell says more than what the service says about the same one. */
export function problemsOf(issues, numbers, fields, problems = []) {
  const people = fields.filter(field => field.part === 'name').map(field => field.role), own = new Set(problems.map(({ row, field }) => row + ' ' + field));
  const theirs = issues.flatMap(({ path, message }) => {
    const [, index, rest = ''] = /^rows\.(\d+)\.?(.*)$/.exec(path) ?? [];
    if (index === undefined) return [{ row: 0, text: message }];
    const row = numbers[Number(index)];
    const earlier = /^The same row is there already, as rows\.(\d+)$/.exec(message);
    if (earlier) return [{ row, text: 'This is the same as row ' + numbers[Number(earlier[1])] + '. Nobody gets the same document twice.' }];
    const [, person, part] = /^people\.(\d+)\.(name|email|language)/.exec(rest) ?? [], id = person === undefined ? rest.startsWith('values.') ? 'blank:' + rest.slice(7) : '' : part + ':' + people[Number(person)];
    if (own.has(row + ' ' + id)) return [];
    const field = fields.find(each => each.id === id);
    return [{ row, text: field && !message.startsWith(field.label) ? field.label + ': ' + (field.part && /^(Invalid|Too small)/i.test(message) ? part === 'email' ? 'This is not a complete email address' : 'There is no name' : message) : message }];
  });
  return [...problems.map(({ row, text }) => ({ row, text })), ...theirs].sort((a, b) => a.row - b.row);
}

const many = (count, one, more) => count + ' ' + (count === 1 ? one : more);
export const documentsText = count => many(count, 'document', 'documents');
/** When everything goes out. `until` is the next midnight of the service, in the time of this computer. */
export function daysText(days, until) {
  if (days.length === 1) return documentsText(days[0].rows) + (days[0].rows === 1 ? ' goes' : ' go') + ' out today.';
  const [first, second, ...later] = days.map(({ rows }) => rows), rest = later.reduce((sum, rows) => sum + rows, 0);
  return (first ? documentsText(first) + (first === 1 ? ' goes' : ' go') + ' out today' : 'Nothing goes out today, because the emails for today are used up') + '. ' + second + ' more ' + (second === 1 ? 'goes' : 'go') + ' out after ' + until +
    (rest ? ', and the other ' + rest + ' on the ' + many(later.length, 'day', 'days') + ' after that' : '') + '. Your account can only send so many emails in a day. The service goes on by itself.';
}

/** Who gets an email from this, and when. `people` is the number of addresses, and `ordered` says that some have to wait for others. */
export function emailsText(days, people, ordered) {
  const [today, ...others] = days.map(({ emails }) => emails), later = others.reduce((sum, emails) => sum + emails, 0), all = today + later;
  const who = people === all ? many(people, 'person gets an email', 'people get an email') : many(people, 'person gets', 'people get') + ' ' + all + ' emails, one for each document';
  return who + (!later ? all === 1 ? ' today' : ', all today' : today ? ': ' + today + ' today and ' + later + ' later' : all === 1 ? ' later' : ', all later') + '.' + (ordered ? ' Whoever signs after somebody else gets it only when the one before has signed.' : '');
}

const states = { waiting: 'Waiting to go out', unsent: 'Not gone out', undelivered: 'The email could not be delivered', deleted: 'Deleted' };
/** `running` is whether the batch still sends. When it does not, nothing waits for its turn any more. */
export const stateOf = ({ status, undelivered, requestStatus }, running) => status !== 'sent' ? status === 'waiting' && running ? 'waiting' : 'unsent' : undelivered ? 'undelivered' : requestStatus ?? 'deleted';
export const stateName = state => states[state] ?? statusNames[state];
/** How many rows there are of each state, in the order in which things happen. */
export function countStates(rows, running) {
  const counts = new Map(['waiting', 'unsent', 'undelivered', 'in_progress', 'completing', 'completed', 'declined', 'expired', 'voided', 'deleted'].map(state => [state, 0]));
  for (const row of rows) { const state = stateOf(row, running); counts.set(state, (counts.get(state) ?? 0) + 1); }
  return [...counts].filter(([, count]) => count).map(([state, count]) => ({ state, count }));
}
/** What "send again" would do something about. The texts of a failed row are gone after 30 days. */
export const sendAgain = rows => rows.filter(row => row.undelivered || row.status === 'waiting' || (row.status === 'failed' && (row.content || row.requestId))).length;

const reasons = {
  invalid_request: 'What the table says does not fit into the document', interrupted: 'The service stopped three times while it made this document', erased: 'The texts were erased, because 30 days had passed',
  unavailable: 'The document could not be made within an hour', email_limit: 'The emails for the day are used up', storage_limit: 'The account has no more room for documents. Ask whoever runs this service',
  signing_certificate_invalid: 'The certificate that signs the finished documents is not valid. Ask whoever runs this service',
  restored: 'It was restored from a backup, or its sending was held. Documents that were sent after that backup are missing here, and their links do not work any more. If you go on, the ones that wait are sent, and some of these people may get a second email',
  sent_before: 'The same went out with another table',
  key_ended: 'The connection between your software and this service was ended or renewed', person_removed: 'The person who sent it has no access any more', account_closed: 'The account was closed',
};
export const reasonText = code => reasons[code] ?? 'Something went wrong in the service';
/** Why a row did not go out. */
export const whyNot = ({ status, reason }) => status === 'failed' ? reasonText(reason) : 'Sending stopped before its turn';
/** One line for the top of the page, which is always true. */
export function shortText({ status, waiting }, rows) {
  const missing = rows.filter(row => row.status !== 'sent').length, sent = rows.length - missing;
  if (status === 'running') return !waiting ? 'The documents are going out now.' : waiting.reason === 'email_limit' ? 'Waiting until tomorrow, because the emails for today are used up.' : 'Waiting, because something is missing at the moment.';
  if (status === 'stopped') return 'Stopped. ' + sent + ' of ' + documentsText(rows.length) + ' went out.';
  if (missing) return 'Finished, but ' + documentsText(missing) + ' did not go out.';
  return rows.every(({ requestStatus }) => requestStatus === 'completed') ? 'Everybody has signed.' : 'All documents were sent.';
}
/** Where the whole batch stands. */
export function batchText({ status, waiting, stoppedFor }, time) {
  if (status === 'running') return waiting ? reasonText(waiting.reason) + '. It is tried again ' + (waiting.reason === 'email_limit' ? 'after ' : 'at ') + time(waiting.until) + '.' : 'The documents go out one after another. You can close this page: the service goes on by itself.';
  if (status === 'stopped') return 'Stopped' + (stoppedFor ? ' by the service. ' + reasonText(stoppedFor) : '') + '. What was sent before can still be signed.';
  return 'What was sent can be signed until its time ends.';
}

/** The list as a table, for a spreadsheet. */
export const listTable = (rows, running = false) => writeTable([['Number', 'People', 'State', 'Reason', 'ID of the document'],
  ...rows.map(row => [row.row, row.names.join(', '), stateName(stateOf(row, running)), stateOf(row, running) === 'unsent' ? whyNot(row) : '', row.requestId ?? ''])]);
/** The rows that failed, with the same columns as the empty table, so that they can be corrected and given again. */
export const failedTable = (rows, fields) => writeTable([fields.map(field => field.label), ...rows.filter(row => row.status === 'failed' && row.content).map(({ content }) =>
  fields.map(field => (field.part ? content.people.find(person => person.role === field.role)?.[field.part] : content.values?.[field.blank]) ?? ''))]);
