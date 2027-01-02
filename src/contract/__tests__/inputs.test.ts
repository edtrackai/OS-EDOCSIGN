import { expect, it } from 'vitest';
import { CreateSignatureRequestSchema, CreateTemplateSchema, LIMITS, PlacementInputSchema, SENDER_CONFIRMATION, signerConsent, signerConsentStatement } from '../index.js';

const signature = { signer: 'one', type: 'signature', page: 1, x: 10, y: 10, width: 100, height: 30 };
const pets = { signer: 'one', key: 'pets', label: 'Pets', kind: 'text', boxes: [{ page: 1, x: 10, y: 50, width: 100, height: 20 }] };
const placement = (...inputs: object[]) => ({ mode: 'fields', fields: [signature], inputs });
const issues = (value: unknown, schema: { safeParse(value: unknown): { error?: { issues: { path: PropertyKey[]; message: string }[] } } } = PlacementInputSchema) =>
  (schema.safeParse(value).error?.issues ?? []).map(({ path, message }) => path.join('.') + ': ' + message);
const request = (placement: unknown) => ({ documentId: 'doc_' + 'a'.repeat(26), title: 'T', senderName: 'S', signers: [{ key: 'one', name: 'A', email: 'a@example.com' }], placement,
  senderConfirmation: { version: SENDER_CONFIRMATION.version, accepted: true, confirmedBy: 'S' } });

it('fills in what was left out, and keeps a placement without inputs as it was', () => {
  expect(PlacementInputSchema.parse(placement(pets))).toMatchObject({ inputs: [{ required: true, size: LIMITS.blankTextPt.default }] });
  expect(PlacementInputSchema.parse({ mode: 'fields', fields: [signature] })).toEqual({ mode: 'fields', fields: [signature] });
  expect(issues(request(placement(pets)), CreateSignatureRequestSchema)).toEqual([]);
});

it('says why a signature page cannot ask for anything', () => {
  expect(issues({ mode: 'signature_page', inputs: [pets] })[0]).toMatch(/needs exact boxes/);
  expect(issues({ mode: 'signature_page', other: 1 })[0]).toMatch(/Unrecognized key/);
  expect(issues(request({ mode: 'signature_page', inputs: [pets] }), CreateSignatureRequestSchema)[0]).toMatch(/needs exact boxes/);
});

it('refuses what makes no sense, with the place of the mistake', () => {
  const box = (x: number, more = {}) => ({ page: 1, x, y: 50, width: 20, height: 20, ...more });
  const tick = { signer: 'one', key: 'tick', label: 'Agreed', kind: 'checkbox', boxes: [{ page: 1, x: 200, y: 50, width: 8, height: 8 }] };
  expect(issues(placement(pets, tick))).toEqual([]);
  expect(issues(placement(tick, { ...tick, boxes: [box(300)] }))).toEqual(['inputs.1.key: Everything that one signer fills in needs a different key']);
  // Two signers can be asked for the same thing.
  expect(issues(placement(tick, { ...tick, signer: 'two', boxes: [box(300)] }))).toEqual([]);
  expect(issues(placement({ ...tick, boxes: [box(200, { width: 41 })] }))[0]).toBe('inputs.0.boxes.0.width: Box width must be at most 40 points');
  expect(issues(placement({ ...tick, boxes: [box(200, { height: 7 })] }))[0]).toBe('inputs.0.boxes.0.height: Box height must be at least 8 points');
  expect(issues(placement({ ...pets, boxes: [box(200, { width: 19 })] }))[0]).toBe('inputs.0.boxes.0.width: Box width must be at least 20 points');
  expect(issues(placement({ ...pets, boxes: [box(15, { y: 15 })] }))[0]).toBe('inputs.0.boxes.0: The box for Pets overlaps box 1 on page 1');
  expect(issues(placement(pets, { ...tick, boxes: [box(20)] }))[0]).toBe('inputs.1.boxes.0: The box for Agreed overlaps the box for Pets on page 1');
  expect(issues(placement({ ...pets, symbol: '£' }))[0]).toMatch(/^inputs\.0\.symbol/);
  expect(issues(placement({ ...tick, maxLength: 5 }))[0]).toMatch(/^inputs\.0\.maxLength/);
  expect(issues(placement({ ...pets, key: 'constructor' }))[0]).toMatch(/reserved/);
  expect(issues(request(placement({ ...pets, signer: 'nobody' })), CreateSignatureRequestSchema)).toEqual(['placement.inputs.0.signer: No signer has this key']);
});

it('has small boxes for initials', () => {
  const initials = { signer: 'one', type: 'initials', page: 1, x: 10, y: 60, width: 30, height: 10 };
  expect(issues({ mode: 'fields', fields: [signature, initials] })).toEqual([]);
  expect(issues({ mode: 'fields', fields: [signature, { ...initials, width: 29 }] })[0]).toMatch(/at least 30/);
  expect(issues({ mode: 'fields', fields: [signature, { ...initials, width: 151 }] })[0]).toMatch(/at most 150/);
});

it('settles the room for every answer before anything is sent', () => {
  const long = (maxLength: number, places: number) => placement({ ...pets, kind: 'lines', maxLength, boxes: Array.from({ length: places }, (_, n) => ({ page: 2 + n, x: 10, y: 10, width: 300, height: 300 })) });
  expect(issues(long(6250, 2))).toEqual([]);
  expect(issues(long(6251, 2))[0]).toMatch(/^inputs: The longest answers could print more than 100000 letters/);
  // Without a maxLength the usual ones count.
  expect(issues(placement(...Array.from({ length: 13 }, (_, n) => ({ ...pets, kind: 'lines', key: 'k' + n, boxes: [{ page: 2 + n, x: 1, y: 1, width: 30, height: 30 }] }))))[0]).toMatch(/longest answers/);
});

it('counts blanks and inputs of a template together', () => {
  const many = (count: number, page: number, more: object) => Array.from({ length: count }, (_, n) => ({ ...more, key: 'k' + n, label: 'L', kind: 'date', boxes: [{ page: page + n, x: 10, y: 50, width: 100, height: 20 }] }));
  const template = (blanks: object[], inputs: object[]) => ({ name: 'N', documentId: 'doc_' + 'a'.repeat(26), title: 'T', roles: [{ key: 'one', label: 'One' }], placement: placement(...inputs), blanks });
  expect(issues(template(many(25, 1, {}), many(25, 40, { signer: 'one' })), CreateTemplateSchema)).toEqual([]);
  expect(issues(template(many(25, 1, {}), many(26, 40, { signer: 'one' })), CreateTemplateSchema)).toEqual(['blanks: There can be at most 50 blanks and inputs together']);
  expect(issues(template(many(1, 1, {}), many(1, 1, { signer: 'one' })), CreateTemplateSchema)).toEqual(['blanks.0.boxes.0: The blank L overlaps the box for L on page 1']);
});

it('has other words only for requests that ask for something', () => {
  expect(signerConsent('Ann', false).text).toBe(signerConsentStatement('Ann'));
  expect(signerConsent('Ann', true).text).toContain('what I filled in is correct');
  expect(signerConsent('Ann', true).version).not.toBe(signerConsent('Ann', false).version);
});
