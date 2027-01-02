import { errorMessage } from './logic.js';
import { keyFrom, inputKinds } from './inputs.js';

export const statusNames = {
  draft: 'Not sent yet', in_progress: 'Waiting for signatures', completing: 'Preparing the signed files',
  completed: 'Finished', declined: 'Declined', voided: 'Cancelled', expired: 'Ran out of time',
};
const personStatus = {
  waiting: 'not their turn yet', invited: 'invited', viewed: 'opened the document', signed: 'signed', declined: 'declined',
};
export function statusOf(request) {
  return request.status === 'voided' && !request.sentAt ? 'Deleted before it was sent' : statusNames[request.status];
}
/** `history` is the evidence in order. It shows when the mail server refused the last email to this person. */
export function describeSigner(signer, request, history = []) {
  if (!request.sentAt) return request.status === 'draft' ? 'not invited yet' : 'was never invited';
  if (signer.status === 'invited' && history.filter(event => event.signerId === signer.id && ['invited', 'invite_failed'].includes(event.type)).at(-1)?.type === 'invite_failed')
    return 'the email could not be sent. Check the address, or send the links again';
  const at = signer.signedAt ?? signer.declinedAt ?? (signer.status === 'viewed' ? signer.viewedAt : null);
  return personStatus[signer.status] + (at ? ' ' + localTime(at) : '');
}
/** Who signs, for a list with many documents. */
export const signersLine = signers => signers.length === 1 ? signers[0].name + ' (' + signers[0].email + ')'
  : signers.slice(0, 3).map(signer => signer.name).join(', ') + (signers.length > 3 ? ' and ' + (signers.length - 3) + ' more' : '');
export function localTime(instant) {
  return new Date(instant).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

const history = {
  created: 'Draft made', sent: 'Sent', invited: 'Invitation accepted by the mail server', invite_failed: 'An invitation could not be sent',
  reminded: 'Reminder accepted by the mail server', link_opened: 'Link opened', document_delivered: 'Document downloaded for reading', placement_changed: 'Boxes changed', signed: 'Signed',
  declined: 'Declined', resent: 'New links sent', voided: 'Cancelled', expired: 'Ran out of time', completed: 'Signed files ready',
  completion_failed: 'The signed files could not be made',
};
export function describeEvent(event, signers) {
  const who = signers.find(signer => signer.id === event.signerId)?.name ?? event.person?.name;
  const reason = event.reason && ['declined', 'voided'].includes(event.type) ? ' – “' + event.reason + '”' : '';
  return localTime(event.occurredAt) + ': ' + (history[event.type] ?? event.type) + (who ? ' (' + who + ')' : '') + reason;
}

/** How often people are reminded, in words. Software may have set another number than the screens offer. */
export const remindName = days => !days ? 'Never' : days === 1 ? 'Every day' : days === 7 ? 'Every week' : 'Every ' + days + ' days';
export const remindChoices = now => [...new Set([0, 2, 3, 7, now ?? 0])].sort((a, b) => a - b);
/** No reminder goes out in the last twelve hours. */
export const endsBefore = (days, expiresAt, now = Date.now()) => days > 0 && now + days * 86_400_000 > Date.parse(expiresAt) - 43_200_000;
export function describeReminders({ reminders, expiresAt, signers }, history, now) {
  if (!reminders) return 'none, reminders are off';
  const refused = reminders.undelivered;
  const failed = refused && (refused === 1 ? 'One person gets no more' : refused + ' people get no more') + ', because some of the emails could not be delivered. Ask ' + (refused === 1 ? 'this person' : 'them') + ' yourself, and check the address.';
  if (reminders.nextAt) return localTime(reminders.nextAt) + (failed ? '. ' + failed : '');
  if (failed) return 'none. ' + failed;
  if (endsBefore(reminders.everyDays, expiresAt, now)) return 'none, because the time to sign ends before that';
  const active = signers.filter(signer => ['invited', 'viewed'].includes(signer.status)), links = history.slice(history.map(event => event.type).lastIndexOf('resent') + 1);
  // The days count from the moment at which the mail server accepted the email with the link.
  if (active.some(signer => !links.some(event => event.type === 'invited' && event.signerId === signer.id))) return remindName(reminders.everyDays).toLowerCase() + ', counted from when the email with the link goes out';
  if (active.length && active.every(signer => history.filter(event => event.type === 'reminded' && event.signerId === signer.id).length >= 5)) return 'none, all 5 were sent';
  return 'none is planned at the moment';
}

/** How the turns are shared out: everybody at once, one after another, or a mix that only other software makes. */
export function turnsOf(people) {
  const orders = new Set(people.map(person => person.order)).size;
  return orders <= 1 ? 'together' : orders === people.length ? 'ordered' : 'kept';
}
export const orderOf = people => [...people].sort((a, b) => a.order - b.order);
/** One turn for each row. With `kept` everybody keeps their own, and who is new comes after them. */
function turnsFor(rows, turns) {
  let last = Math.max(0, ...rows.map(row => row.order ?? 0));
  return rows.map((row, index) => turns === 'together' ? 1 : turns === 'ordered' ? index + 1 : row.order ?? Math.min(20, ++last));
}
/** The roles of a template. The key comes from the name when a role is new, because software has to use it. */
export function rolesFrom(rows, turns, taken = []) {
  const used = new Set([...taken, ...rows.map(row => row.key)]), orders = turnsFor(rows, turns);
  return rows.map((row, index) => {
    let { key } = row;
    if (!key) used.add(key = keyFrom(row.label, 'role', used));
    return { key, label: row.label.trim(), order: orders[index] };
  });
}
export const blankKinds = { text: 'One line of text', lines: 'Text with several lines', date: 'A date', money: 'An amount of money' };
/** The blanks of a template. As with a role, the key comes from the name when a blank is new. */
export function blanksFrom(rows, taken = []) {
  // These two names mean something else to a program.
  const used = new Set(['constructor', 'prototype', ...taken, ...rows.map(row => row.key)]);
  return rows.map(({ key, label, kind, required, size, symbol = '', boxes = [] }) => {
    if (!key) used.add(key = keyFrom(label, 'blank', used));
    return { key, label: label.trim(), kind, required, size, ...(kind === 'money' && symbol.trim() ? { symbol: symbol.trim() } : {}), boxes };
  });
}
/** The box editor knows people. A blank stands in for one there, with a key that no person can have. */
const blankPerson = 'blank:';
export const blankPeople = blanks => blanks.map(({ key, label, size }, index) => ({ id: blankPerson + key, key: blankPerson + key, name: label, order: 100 + index, blank: size }));
export const blankBoxes = blanks => blanks.flatMap(({ key, boxes }) => boxes.map(box => ({ ...box, type: 'blank', signer: blankPerson + key })));
/** Takes what the box editor has apart again. */
export function splitBoxes({ fields, inputs }, blanks) {
  const own = fields.filter(box => !box.signer?.startsWith(blankPerson));
  return { placement: own.length ? { mode: 'fields', fields: own, ...(inputs?.length ? { inputs } : {}) } : { mode: 'signature_page' },
    blanks: blanks.map(blank => ({ ...blank, boxes: fields.filter(box => box.signer === blankPerson + blank.key).map(({ page, x, y, width, height }) => ({ page, x, y, width, height })) })) };
}
export const describeBlanks = blanks => blanks.map(({ label, kind, required, symbol, boxes }) => label + ': ' + blankKinds[kind].toLowerCase() + (symbol ? ' in ' + symbol : '') +
  (required ? ', has to be filled in' : ', can stay empty') + ' – page ' + [...new Set(boxes.map(box => box.page))].join(', '));
/** The boxes of the roles that are still there. */
export function roleBoxes(placement, roles) {
  const fields = placement.mode === 'fields' ? placement.fields.filter(box => roles.some(role => role.key === box.signer)) : [];
  const inputs = placement.mode === 'fields' ? (placement.inputs ?? []).filter(input => roles.some(role => role.key === input.signer)) : [];
  return fields.length ? { mode: 'fields', fields, ...(inputs.length ? { inputs } : {}) } : { mode: 'signature_page' };
}
/** Who signs when a template is used. The rows of the roles come first, in the order of the template. */
export function templatePeople(roles, rows) {
  const together = turnsOf(roles) === 'together', last = Math.max(...roles.map(role => role.order));
  const typed = rows.map(row => ({ name: row.name.trim(), email: row.email.trim() }));
  const extra = signersFrom(typed.slice(roles.length), 'ordered', roles.map(role => role.key));
  return { people: roles.map((role, index) => ({ role: role.key, ...typed[index] })),
    extraPeople: extra.map(person => ({ ...person, order: together ? last : Math.min(20, last + person.order) })) };
}
/** The service names roles and boxes. On the screen they are all people, in the order of the rows. */
export function templateProblem(error, template, otherwise = 'choose that they sign on a page at the end') {
  if (!Array.isArray(error?.issues)) return error;
  const { roles, placement } = template;
  return { ...error, issues: error.issues.map(issue => {
    const [, kind, index, rest = ''] = /^(people|extraPeople|fields)\.(\d+)(\..*)?$/.exec(issue.path ?? '') ?? [];
    if (!kind) return issue;
    const box = kind === 'fields' && placement.mode === 'fields' ? placement.fields[index] : undefined;
    if (kind === 'fields') return box ? { path: 'signers.' + roles.findIndex(role => role.key === box.signer) + '.name',
      message: 'This name is too long for its box. Use a shorter one, or ' + otherwise + '.' } : issue;
    return { ...issue, path: 'signers.' + (Number(index) + (kind === 'extraPeople' ? roles.length : 0)) + rest };
  }) };
}

/**
 * The rows as typed in, in order. `turns` says who gets the document when. Boxes follow the key, so a
 * person keeps theirs when moved, and a new person never gets a key that somebody in the old draft had.
 */
export function signersFrom(rows, turns, taken = []) {
  const used = new Set([...taken, ...rows.map(row => row.key)]);
  const orders = turnsFor(rows, turns);
  let number = 0;
  const free = () => { do number++; while (used.has('person' + number)); return 'person' + number; };
  return rows.map((row, index) => ({ key: row.key ?? free(), name: row.name.trim(), email: row.email.trim(), order: orders[index] }));
}
/** The boxes of the people who are still there, by key. */
export function carryBoxes(placement, before, now) {
  if (placement.mode !== 'fields') return placement;
  const carry = boxes => boxes.map(({ id, signerId, ...box }) => ({ ...box, signer: before.find(signer => signer.id === signerId)?.key }));
  return roleBoxes({ mode: 'fields', fields: carry(placement.fields), inputs: carry(placement.inputs ?? []) }, now);
}
export function titleFrom(filename) {
  return filename.replace(/\.pdf$/i, '').replace(/[_\s]+/g, ' ').trim().slice(0, 200);
}
export function fileName(title, file) {
  const base = title.replace(/[\\/:*?"<>|\p{Cc}]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'document';
  return base + { sealed: ' (signed).pdf', certificate: ' (certificate).pdf', proof: ' (proof).json', original: ' (original).pdf', presented: '.pdf' }[file];
}

/** The boxes as the placing page numbers them, with the person's name instead of an id. In a template they belong to roles. */
export function describeBoxes(placement, signers) {
  if (placement.mode !== 'fields') return [];
  const whose = field => { const owner = signers.find(each => field.signerId ? each.id === field.signerId : each.key === field.signer); return owner?.name ?? owner?.label ?? 'Unknown'; };
  return [...placement.fields.map((field, index) => 'Box ' + (index + 1) + ': ' + whose(field) + ' – ' + field.type + ', page ' + field.page),
    ...(placement.inputs ?? []).map(input => whose(input) + ' fills in “' + input.label + '” – ' + inputKinds[input.kind].toLowerCase() + (input.symbol ? ' in ' + input.symbol : '') +
      (!input.required ? ', can stay empty' : input.kind === 'checkbox' ? ', has to be ticked' : ', has to be filled in') + ', page ' + [...new Set(input.boxes.map(box => box.page))].join(', '))];
}

const labels = { title: 'Title', message: 'Message', senderName: 'Sender', expiresInDays: 'Days to sign', documentId: 'Document' };
const own = {
  invalid_state: 'Something changed in the meantime, so this is no longer possible. Open the document again to see where it stands.',
  placement_changed: 'The boxes were changed in another window. Check the document again before you send it.',
  // The service died while it made the PDF, or it takes very long. After ten minutes the next try starts again.
  idempotency_in_progress: 'This document is still being made. Try again in a few minutes.',
  not_found: 'This document could not be found.',
  connection: 'The connection was lost. Check it and try again.',
  hash: 'The downloaded file is not complete. Try again.',
};
export function officeMessage(error) {
  const issues = Array.isArray(error?.issues) ? error.issues.filter(issue => typeof issue?.message === 'string') : [];
  if (issues.length) return issues.map(({ path = '', message }) => {
    const person = /^signers\.(\d+)(?:\.(\w+))?/.exec(path);
    const role = /^roles\.(\d+)/.exec(path);
    const label = role ? 'Role ' + (Number(role[1]) + 1) : person ? 'Person ' + (Number(person[1]) + 1) + (person[2] ? ', ' + person[2] : '') : labels[path];
    return (label ? label + ': ' : '') + message;
  }).join('\n');
  // Only messages written by the service or this page, never the browser's own wording.
  return own[error?.code] ?? (typeof error?.code === 'string' && error.message ? error.message : errorMessage(error?.code));
}
