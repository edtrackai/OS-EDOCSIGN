import { expect, test } from 'vitest';
import { RequestStatusSchema } from '../../contract/index.js';
import { carryBoxes, describeBoxes, describeEvent, describeSigner, fileName, localTime, officeMessage, signersFrom, statusNames, statusOf, titleFrom } from '../client/office-logic.js';

test('every status has a name people understand', () => {
  expect(Object.keys(statusNames).sort()).toEqual([...RequestStatusSchema.options].sort());
});
test('people get one turn together or one each, in the order typed', () => {
  const rows = [{ name: ' Ada ', email: ' ada@example.com ' }, { name: 'Ben', email: 'ben@example.com' }];
  expect(signersFrom(rows, true)).toEqual([{ key: 'person1', name: 'Ada', email: 'ada@example.com', order: 1 }, { key: 'person2', name: 'Ben', email: 'ben@example.com', order: 1 }]);
  expect(signersFrom(rows, false).map(signer => signer.order)).toEqual([1, 2]);
});
test('a person keeps their key when moved, and a new person never gets the key of somebody removed', () => {
  const ada = { key: 'person1', name: 'Ada', email: 'ada@example.com' }, ben = { key: 'person2', name: 'Ben', email: 'ben@example.com' }, cat = { name: 'Cat', email: 'cat@example.com' };
  const before = [{ id: 'sgn_1', key: 'person1' }, { id: 'sgn_2', key: 'person2' }], keys = before.map(signer => signer.key);
  const named = (rows: Parameters<typeof signersFrom>[0]) => signersFrom(rows, false, keys).map(({ key, name, order }) => [key, name, order]);
  expect(named([ben, ada])).toEqual([['person2', 'Ben', 1], ['person1', 'Ada', 2]]);
  expect(named([cat, ben])).toEqual([['person3', 'Cat', 1], ['person2', 'Ben', 2]]);
  const field = (id: string, signerId: string, x: number) => ({ id, signerId, type: 'signature' as const, page: 1, x, y: 0, width: 100, height: 40 });
  const placement = { mode: 'fields' as const, fields: [field('fld_1', 'sgn_1', 10), field('fld_2', 'sgn_2', 20)] };
  expect(carryBoxes(placement, before, [{ key: 'person3' }, { key: 'person2' }])).toEqual([{ signer: 'person2', type: 'signature', page: 1, x: 20, y: 0, width: 100, height: 40 }]);
  expect(carryBoxes({ mode: 'signature_page' }, before, before)).toEqual([]);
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
  expect(officeMessage({ code: 'placement_changed', message: 'x' })).toContain('Check the document again');
  expect(officeMessage(new TypeError('secret detail of the browser'))).toBe('Something went wrong. Please try again.');
  expect(officeMessage(undefined)).toBe('Something went wrong. Please try again.');
});
