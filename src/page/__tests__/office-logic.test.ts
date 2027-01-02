import { expect, test } from 'vitest';
import { RequestStatusSchema } from '../../contract/index.js';
import { blankBoxes, blankPeople, blanksFrom, carryBoxes, describeBlanks, describeBoxes, describeEvent, describeReminders, describeSigner, fileName, localTime, officeMessage, orderOf, remindChoices, remindName, roleBoxes, rolesFrom, signersFrom, splitBoxes, statusNames, statusOf, templatePeople, templateProblem, titleFrom, turnsOf } from '../client/office-logic.js';

test('every status has a name people understand', () => {
  expect(Object.keys(statusNames).sort()).toEqual([...RequestStatusSchema.options].sort());
});
test('people get one turn together or one each, in the order typed', () => {
  const rows = [{ name: ' Ada ', email: ' ada@example.com ' }, { name: 'Ben', email: 'ben@example.com' }];
  expect(signersFrom(rows, 'together')).toEqual([{ key: 'person1', name: 'Ada', email: 'ada@example.com', order: 1 }, { key: 'person2', name: 'Ben', email: 'ben@example.com', order: 1 }]);
  expect(signersFrom(rows, 'ordered').map(signer => signer.order)).toEqual([1, 2]);
});
test('turns that other software mixed stay as they are, and who is new comes last', () => {
  const at = (...orders: number[]) => orders.map((order, index) => ({ order, name: 'P' + index, email: 'p@example.com', key: 'k' + index }));
  expect([at(1), at(1, 1), at(1, 2), at(1, 1, 2)].map(turnsOf)).toEqual(['together', 'together', 'ordered', 'kept']);
  expect(signersFrom([...orderOf(at(2, 1, 1)), { name: 'New', email: 'n@example.com' }], 'kept').map(({ key, order }) => [key, order])).toEqual([['k1', 1], ['k2', 1], ['k0', 2], ['person1', 3]]);
  expect(signersFrom([...at(1, 20, 20), { name: 'New', email: 'n@example.com' }], 'kept').at(-1)!.order).toBe(20);
});
test('a role gets a key that software can use, once and for good', () => {
  const keys = (rows: Parameters<typeof rolesFrom>[0], taken?: string[]) => rolesFrom(rows, 'ordered', taken).map(role => role.key);
  expect(keys([{ label: ' Véndor & Son ' }, { label: 'Buyer' }, { label: 'buyer' }, { label: '买方' }, { label: '卖方' }])).toEqual(['vendor_son', 'buyer', 'buyer2', 'role1', 'role2']);
  // Another name, another place in the order, and a role that was removed before.
  expect(rolesFrom([{ key: 'buyer', label: 'Purchaser', order: 1 }, { label: 'Seller' }], 'ordered', ['seller'])).toEqual([{ key: 'buyer', label: 'Purchaser', order: 1 }, { key: 'seller2', label: 'Seller', order: 2 }]);
  expect(keys([{ label: 'x'.repeat(200) }])[0]).toMatch(/^[a-z0-9_]{1,64}$/);
  const at = { type: 'signature' as const, page: 1, x: 0, y: 0, width: 100, height: 40 };
  const placement = { mode: 'fields' as const, fields: [{ signer: 'a', ...at }, { signer: 'b', ...at }] };
  expect(roleBoxes(placement, [{ key: 'b' }])).toEqual({ mode: 'fields', fields: [{ signer: 'b', ...at }] });
  expect(roleBoxes(placement, [{ key: 'c' }])).toEqual({ mode: 'signature_page' });
  expect(describeBoxes(placement, [{ key: 'a', label: 'Buyer' }, { key: 'b', label: 'Seller' }])).toEqual(['Box 1: Buyer – signature, page 1', 'Box 2: Seller – signature, page 1']);
});
test('blanks get keys for software, and go through the box editor and back unchanged', () => {
  const row = (label: string, extra = {}) => ({ label, kind: 'text' as const, required: true, size: 11, ...extra });
  expect(blanksFrom([row(' Monthly rent ', { kind: 'money', symbol: ' £ ' }), row('Address', { symbol: 'x' }), row('Constructor'), row('租金')], ['address'])).toEqual([
    { key: 'monthly_rent', ...row('Monthly rent', { kind: 'money', symbol: '£' }), boxes: [] }, { key: 'address2', ...row('Address'), boxes: [] },
    { key: 'constructor2', ...row('Constructor'), boxes: [] }, { key: 'blank1', ...row('租金'), boxes: [] }]);
  const place = { page: 1, x: 10, y: 10, width: 100, height: 20 }, sign = { signer: 'rent', type: 'signature' as const, ...place, y: 200 };
  // A role and a blank can have the same key.
  const blanks = [{ key: 'rent', ...row('Rent', { kind: 'money', symbol: '£' }), boxes: [place, { ...place, page: 3 }] }, { key: 'note', ...row('Note', { required: false }), boxes: [{ ...place, y: 50 }] }];
  expect(blankPeople(blanks).map(each => each.blank)).toEqual([11, 11]);
  expect(splitBoxes({ fields: [sign, ...blankBoxes(blanks)] }, blanks)).toEqual({ placement: { mode: 'fields', fields: [sign] }, blanks });
  expect(splitBoxes({ fields: blankBoxes(blanks) }, blanks).placement).toEqual({ mode: 'signature_page' });
  expect(describeBlanks(blanks)).toEqual(['Rent: an amount of money in £, has to be filled in – page 1, 3', 'Note: one line of text, can stay empty – page 1']);
});
test('people are matched to the roles by row, and a refusal is shown at the right person', () => {
  const roles = [{ key: 'person1', label: 'A', order: 1 }, { key: 'b', label: 'B', order: 2 }], row = (name: string) => ({ name, email: name + '@example.com' });
  expect(templatePeople(roles, [row('ada'), row('ben'), row('cat'), row('dan')])).toEqual({
    people: [{ role: 'person1', ...row('ada') }, { role: 'b', ...row('ben') }],
    // Never the key of a role, and always after everybody else.
    extraPeople: [{ key: 'person2', ...row('cat'), order: 3 }, { key: 'person3', ...row('dan'), order: 4 }] });
  expect(templatePeople(roles.map(role => ({ ...role, order: 1 })), [row('ada'), row('ben'), row('cat')]).extraPeople[0]!.order).toBe(1);
  const box = { type: 'name' as const, page: 1, x: 0, y: 0, width: 100, height: 40 };
  const placement = { mode: 'fields' as const, fields: [{ signer: 'b', ...box }] };
  const shown = (path: string) => officeMessage(templateProblem({ code: 'invalid_request', issues: [{ path, message: 'Wrong' }] }, { roles, placement }));
  expect([shown('people.1.email'), shown('extraPeople.0.name'), shown('title')]).toEqual(['Person 2, email: Wrong', 'Person 3, name: Wrong', 'Title: Wrong']);
  expect(shown('fields.0')).toContain('Person 2, name: This name is too long for its box.');
  expect(officeMessage(templateProblem({ code: 'invalid_request', issues: [{ path: 'fields.0', message: 'Wrong' }] }, { roles, placement }, 'make its box larger in the next step'))).toContain('or make its box larger in the next step.');
  expect(templateProblem({ code: 'connection' }, { roles, placement })).toEqual({ code: 'connection' });
});
test('a person keeps their key when moved, and a new person never gets the key of somebody removed', () => {
  const ada = { key: 'person1', name: 'Ada', email: 'ada@example.com' }, ben = { key: 'person2', name: 'Ben', email: 'ben@example.com' }, cat = { name: 'Cat', email: 'cat@example.com' };
  const before = [{ id: 'sgn_1', key: 'person1' }, { id: 'sgn_2', key: 'person2' }], keys = before.map(signer => signer.key);
  const named = (rows: Parameters<typeof signersFrom>[0]) => signersFrom(rows, 'ordered', keys).map(({ key, name, order }) => [key, name, order]);
  expect(named([ben, ada])).toEqual([['person2', 'Ben', 1], ['person1', 'Ada', 2]]);
  expect(named([cat, ben])).toEqual([['person3', 'Cat', 1], ['person2', 'Ben', 2]]);
  const field = (id: string, signerId: string, x: number) => ({ id, signerId, type: 'signature' as const, page: 1, x, y: 0, width: 100, height: 40 });
  const placement = { mode: 'fields' as const, fields: [field('fld_1', 'sgn_1', 10), field('fld_2', 'sgn_2', 20)] };
  expect(carryBoxes(placement, before, [{ key: 'person3' }, { key: 'person2' }])).toEqual({ mode: 'fields', fields: [{ signer: 'person2', type: 'signature', page: 1, x: 20, y: 0, width: 100, height: 40 }] });
  expect(carryBoxes({ mode: 'signature_page' }, before, before)).toEqual({ mode: 'signature_page' });
  // What signers fill in goes along with the people who are still there.
  const ask = (signerId: string, label: string) => ({ signerId, key: 'pets', label, kind: 'text' as const, required: true, size: 11, boxes: [{ page: 2, x: 0, y: 0, width: 100, height: 20 }] });
  const asked = { ...placement, inputs: [ask('sgn_1', 'Pets'), ask('sgn_2', 'Cars')] };
  const { signerId: _, ...cars } = ask('', 'Cars');
  expect(carryBoxes(asked, before, [{ key: 'person2' }])).toMatchObject({ inputs: [{ signer: 'person2', ...cars }] });
  expect(describeBoxes(asked, [{ id: 'sgn_1', name: 'Ada' }, { id: 'sgn_2', name: 'Ben' }]).slice(2)).toEqual(['Ada fills in “Pets” – one line of text, has to be filled in, page 2', 'Ben fills in “Cars” – one line of text, has to be filled in, page 2']);
});
test('titles and file names are safe to use', () => {
  expect(titleFrom('Supply_agreement  2027.PDF')).toBe('Supply agreement 2027');
  expect(fileName('Lease: 4/5 "Main" St', 'sealed')).toBe('Lease 4 5 Main St (signed).pdf');
  expect(fileName('??', 'proof')).toBe('document (proof).json');
  expect(fileName('a'.repeat(200), 'original')).toBe('a'.repeat(80) + ' (original).pdf');
});
test('boxes, people and history are described by name', () => {
  const signers = [{ id: 'sgn_1', name: 'Ada' }];
  const field = { id: 'fld_1', signerId: 'sgn_1', type: 'signature' as const, page: 2, x: 0, y: 0, width: 100, height: 40 };
  expect(describeBoxes({ mode: 'fields', fields: [field] }, signers)).toEqual(['Box 1: Ada – signature, page 2']);
  expect(describeBoxes({ mode: 'signature_page' }, signers)).toEqual([]);
  const at = '2027-01-02T03:04:05.000Z', none = { id: 'sgn_1', viewedAt: null, signedAt: null, declinedAt: null };
  expect(describeSigner({ status: 'waiting', ...none }, { status: 'draft', sentAt: null })).toBe('not invited yet');
  expect(describeSigner({ status: 'waiting', ...none }, { status: 'voided', sentAt: null })).toBe('was never invited');
  const sent = { status: 'in_progress' as const, sentAt: at };
  expect(describeSigner({ status: 'waiting', ...none }, sent)).toBe('not their turn yet');
  expect(describeSigner({ status: 'signed', ...none, viewedAt: at, signedAt: at }, sent)).toBe('signed ' + localTime(at));
  const failed = { type: 'invite_failed' as const, signerId: 'sgn_1' }, invited = { type: 'invited' as const, signerId: 'sgn_1' };
  expect(describeSigner({ status: 'invited', ...none }, sent, [invited, { ...failed, signerId: 'sgn_2' }])).toBe('invited');
  expect(describeSigner({ status: 'invited', ...none }, sent, [failed, invited])).toBe('invited');
  expect(describeSigner({ status: 'invited', ...none }, sent, [invited, failed])).toContain('could not be sent');
  expect(statusOf(sent)).toBe('Waiting for signatures');
  expect(statusOf({ status: 'voided', sentAt: at })).toBe('Cancelled');
  expect(statusOf({ status: 'voided', sentAt: null })).toBe('Deleted before it was sent');
  const person = { id: 'ann', name: 'Ann', email: 'ann@example.com' };
  expect(describeEvent({ type: 'sent', occurredAt: at, signerId: null, reason: null, person }, signers)).toBe(localTime(at) + ': Sent (Ann)');
  expect(describeEvent({ type: 'declined', occurredAt: at, signerId: 'sgn_1', reason: 'Wrong price' }, signers)).toBe(localTime(at) + ': Declined (Ada) – “Wrong price”');
});
test('problems name the person or field they belong to', () => {
  expect(officeMessage({ code: 'invalid_request', issues: [{ path: 'signers.1.email', message: 'Invalid email address' }, { path: 'title', message: 'Too long' }, { path: '', message: 'Odd' }] }))
    .toBe('Person 2, email: Invalid email address\nTitle: Too long\nOdd');
  expect(officeMessage({ code: 'document_encrypted', message: 'Password-protected PDFs cannot be signed.' })).toBe('Password-protected PDFs cannot be signed.');
  expect(officeMessage({ code: 'idempotency_in_progress', message: 'x' })).toBe('This document is still being made. Try again in a few minutes.');
  expect(officeMessage({ code: 'placement_changed', message: 'x' })).toContain('Check the document again');
  expect(officeMessage(new TypeError('secret detail of the browser'))).toBe('Something went wrong. Please try again.');
  expect(officeMessage(undefined)).toBe('Something went wrong. Please try again.');
});

test('says when the next reminder goes out, and why there is none', () => {
  const now = Date.parse('2027-01-02T12:00:00Z'), expiresAt = '2027-01-16T12:00:00Z', reminders = { everyDays: 3, sent: 1, nextAt: '2027-01-05T12:00:00Z' };
  const signers = [{ id: 'a', status: 'viewed' as const }, { id: 'b', status: 'waiting' as const }], request = { expiresAt, signers, reminders: { ...reminders, nextAt: null } };
  const on = (type: 'invited' | 'reminded' | 'resent', signerId: string | null = 'a') => ({ type, signerId });
  expect(describeReminders({ expiresAt, signers, reminders }, [], now)).toBe(localTime(reminders.nextAt));
  for (const history of [[], [on('invited', 'b')], [on('invited'), on('reminded'), on('resent', null)]]) expect(describeReminders(request, history, now)).toBe('every 3 days, counted from when the email with the link goes out');
  expect(describeReminders(request, [on('invited'), on('reminded')], now)).toBe('none is planned at the moment');
  expect(describeReminders(request, [...Array(5).fill(on('reminded')), on('resent', null), on('invited')], now)).toBe('none, all 5 were sent');
  expect(describeReminders({ ...request, expiresAt: '2027-01-05T23:59:59Z' }, [], now)).toBe('none, because the time to sign ends before that');
  const undelivered = (people: number, nextAt: string | null = null) => describeReminders({ ...request, reminders: { ...reminders, nextAt, undelivered: people } }, [], now);
  expect(undelivered(1)).toBe('none. One person gets no more, because some of the emails could not be delivered. Ask this person yourself, and check the address.');
  expect(undelivered(2, reminders.nextAt)).toBe(localTime(reminders.nextAt) + '. 2 people get no more, because some of the emails could not be delivered. Ask them yourself, and check the address.');
  for (const off of [{ reminders: null }, {}]) expect(describeReminders({ expiresAt, signers, ...off }, [], now)).toBe('none, reminders are off');
  expect([undefined, null, 1, 3, 7].map(remindName)).toEqual(['Never', 'Never', 'Every day', 'Every 3 days', 'Every week']);
  expect([remindChoices(null), remindChoices(5), remindChoices(7)]).toEqual([[0, 2, 3, 7], [0, 2, 3, 5, 7], [0, 2, 3, 7]]);
});
