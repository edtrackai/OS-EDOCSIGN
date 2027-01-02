import { describe, expect, it } from 'vitest';
import {
  API_ROUTES,
  CreateRequestFromTemplateSchema,
  CreateSignatureRequestSchema,
  CreateTemplateSchema,
  CreateWebhookEndpointSchema,
  EsignError,
  LINK_ROUTES,
  OfficeTemplateDraftSchema,
  OfficeDraftSchema, OfficeTemplateSchema,
  PATH_ID_KINDS,
  SENDER_CONFIRMATION,
  SaveTemplateSchema,
  SubmitSignatureSchema,
  pageUrl,
} from '../index.js';

const documentId = `doc_${'a'.repeat(26)}`;
const confirmation = { version: SENDER_CONFIRMATION.version, accepted: true, confirmedBy: 'Olu Sender' };

function request(overrides: Record<string, unknown> = {}) {
  return {
    documentId,
    title: 'Supply contract',
    senderName: 'Example Ltd',
    signers: [
      { key: 'buyer', name: 'Ada Buyer', email: 'ada@example.com', order: 1 },
      { key: 'seller', name: 'Sam Seller', email: 'sam@example.com', order: 2 },
    ],
    senderConfirmation: confirmation,
    ...overrides,
  };
}

function paths(input: unknown): string[] {
  const result = CreateSignatureRequestSchema.safeParse(input);
  return result.success ? [] : result.error.issues.map((issue) => issue.path.join('.'));
}

const box = { page: 1, x: 10, y: 10, width: 120, height: 40 };

describe('creating a signature request', () => {
  it('needs only a document, a sender, signers and the confirmation', () => {
    const parsed = CreateSignatureRequestSchema.parse(request());
    expect(parsed.placement).toEqual({ mode: 'signature_page' });
    expect(parsed.send).toBe(true);
    expect(parsed.expiresInDays).toBe(14);
  });

  it('refuses to go ahead without the sender confirmation', () => {
    expect(paths(request({ senderConfirmation: undefined }))).toEqual(['senderConfirmation']);
    expect(paths(request({ senderConfirmation: { ...confirmation, accepted: false } }))).toEqual([
      'senderConfirmation.accepted',
    ]);
    expect(paths(request({ senderConfirmation: { ...confirmation, version: 'old' } }))).toEqual([
      'senderConfirmation.version',
    ]);
    expect(paths(request({ senderConfirmation: { ...confirmation, confirmedBy: ' ' } }))).toEqual([
      'senderConfirmation.confirmedBy',
    ]);
  });

  it('allows two signers to share an email but not a key', () => {
    const shared = [
      { key: 'one', name: 'Ada', email: 'home@example.com' },
      { key: 'two', name: 'Sam', email: 'home@example.com' },
    ];
    expect(paths(request({ signers: shared }))).toEqual([]);
    expect(paths(request({ signers: shared.map((signer) => ({ ...signer, key: 'one' })) }))).toEqual(['signers.1.key']);
  });

  it('needs a signature box for every signer before sending, but not for a draft', () => {
    const placement = { mode: 'fields', fields: [{ signer: 'buyer', type: 'signature', ...box }] };
    expect(paths(request({ placement }))).toEqual(['signers.1']);
    expect(paths(request({ placement, send: false }))).toEqual([]);
  });

  it('refuses a box for somebody who is not a signer', () => {
    const placement = { mode: 'fields', fields: [{ signer: 'stranger', type: 'signature', ...box }] };
    expect(paths(request({ placement, send: false }))).toEqual(['placement.fields.0.signer']);
  });

  it('refuses unknown fields', () => {
    expect(paths(request({ accountId: 'acc_someone_else' }))).toEqual(['']);
  });
});

describe('templates', () => {
  const roles = [{ key: 'landlord', label: 'Landlord', order: 1 }, { key: 'tenant', label: 'Tenant', order: 2 }];
  const fields = [{ signer: 'landlord', type: 'signature', ...box }, { signer: 'tenant', type: 'signature', ...box, x: 200 }];
  const template = (overrides: Record<string, unknown> = {}) => ({ name: 'Lease', documentId, title: 'Lease', roles, placement: { mode: 'fields', fields }, ...overrides });
  const wrong = (schema: { safeParse(value: unknown): { success: boolean; error?: { issues: { path: PropertyKey[] }[] } } }, value: unknown) =>
    schema.safeParse(value).error?.issues.map((issue) => issue.path.join('.')) ?? [];

  it('keep only what can be used as it is', () => {
    expect(wrong(CreateTemplateSchema, template({ reference: 'lease-2027' }))).toEqual([]);
    expect(CreateTemplateSchema.parse(template({ placement: undefined }))).toMatchObject({ placement: { mode: 'signature_page' }, expiresInDays: 14 });
    expect(wrong(CreateTemplateSchema, template({ roles: [], placement: undefined }))).toEqual(['roles']);
    expect(wrong(CreateTemplateSchema, template({ roles: [roles[0], roles[0]], placement: undefined }))).toEqual(['roles.1.key']);
    expect(wrong(CreateTemplateSchema, template({ placement: { mode: 'fields', fields: [fields[0]] } }))).toEqual(['roles.1']);
    expect(wrong(CreateTemplateSchema, template({ roles: [roles[0]] }))).toEqual(['placement.fields.1.signer']);
    expect(wrong(CreateTemplateSchema, template({ reference: '../lease' }))).toEqual(['reference']);
    // A confirmation is given for one document at a time, and people are never part of a template.
    expect(wrong(CreateTemplateSchema, template({ senderConfirmation: confirmation }))).toEqual(['']);
    expect(wrong(CreateTemplateSchema, template({ roles: [{ ...roles[0], email: 'ada@example.com' }], placement: undefined }))).toEqual(['roles.0']);
  });
  it('can have blanks that stand apart and have keys that are safe to use', () => {
    const blank = (overrides: Record<string, unknown> = {}) => ({ key: 'rent', label: 'Rent', kind: 'money', symbol: '£', ...overrides });
    const place = (overrides: Record<string, unknown> = {}) => ({ page: 1, x: 50, y: 300, width: 500, height: 20, ...overrides });
    const clean = (overrides: Record<string, unknown> = {}) => blank({ boxes: [place()], ...overrides });
    const issues = (...blanks: unknown[]) => wrong(CreateTemplateSchema, template({ blanks }));
    expect(CreateTemplateSchema.parse(template())).not.toHaveProperty('blanks');
    expect(CreateTemplateSchema.parse(template({ blanks: [clean()] })).blanks).toEqual([{ ...clean(), required: true, size: 11 }]);
    expect(issues(clean(), clean({ key: 'two', boxes: [place({ page: 2 })] }))).toEqual([]);
    expect(issues(clean(), clean({ key: 'two', boxes: [place({ x: 549 })] }))).toEqual(['blanks.1.boxes.0']);
    expect(issues(clean({ boxes: [place(), place({ y: 319 })] }))).toEqual(['blanks.0.boxes.1']);
    expect(issues(clean({ boxes: [{ page: 1, x: box.x, y: box.y, width: 20, height: 8 }] }))).toEqual(['blanks.0.boxes.0']);
    expect(issues(clean(), clean({ boxes: [place({ page: 2 })] }))).toEqual(['blanks.1.key']);
    for (const key of ['constructor', '__proto__', 'a b', '']) expect(issues(clean({ key }))).toEqual(['blanks.0.key']);
    expect(issues(clean({ kind: 'text' }))).toEqual(['blanks.0.symbol']);
    expect(issues(clean({ boxes: [] }))).toEqual(['blanks.0.boxes']);
    expect(issues(clean({ boxes: [place({ width: 801 })] }))).toEqual(['blanks.0.boxes.0.width']);
    expect(issues(clean({ size: 5 }))).toEqual(['blanks.0.size']);
    expect(issues(...Array.from({ length: 11 }, (_, n) => clean({ key: 'k' + n, boxes: Array.from({ length: 10 }, (_, m) => place({ page: 1 + n * 10 + m })) })))).toEqual(['blanks']);
    for (const [values, path] of [[{ a: 'x'.repeat(6000), b: 'x'.repeat(6000) }, 'values'], [{ rent: 5 }, 'values.rent'], [JSON.parse('{"__proto__":"x"}'), 'values.__proto__'], [['x'], 'values']] as const)
      expect(wrong(OfficeDraftSchema, { documentId, title: 'Lease', senderName: 'Ltd', signers: [{ key: 'one', name: 'Ada', email: 'ada@example.com' }], replaces: `req_${'a'.repeat(26)}`, values })).toEqual([path]);
    expect(wrong(OfficeDraftSchema, { documentId, title: 'Lease', senderName: 'Ltd', signers: [{ key: 'one', name: 'Ada', email: 'ada@example.com' }], values: { rent: '5' } })).toEqual(['values']);
  });
  it('can only get a reference from the connected software, and never another one', () => {
    expect(wrong(OfficeTemplateSchema, template())).toEqual([]);
    expect(wrong(OfficeTemplateSchema, template({ reference: 'lease' }))).toEqual(['']);
    expect(wrong(SaveTemplateSchema, template({ baseVersion: 1 }))).toEqual([]);
    expect(wrong(SaveTemplateSchema, template({ baseVersion: 1, reference: 'lease' }))).toEqual(['']);
    for (const baseVersion of [undefined, 0, 1.5, 2 ** 31, '1']) expect(wrong(SaveTemplateSchema, template({ baseVersion }))).toEqual(['baseVersion']);
  });
  it('are used with one person for each role, and always with the confirmation', () => {
    const people = [{ role: 'landlord', name: 'Ada', email: 'ada@example.com' }, { role: 'tenant', name: 'Ben', email: 'ben@example.com' }];
    const use = (overrides: Record<string, unknown> = {}) => ({ template: { reference: 'lease' }, people, senderName: 'Example Ltd', senderConfirmation: confirmation, ...overrides });
    const extra = (key: string) => ({ key, name: 'Cat', email: 'cat@example.com' });
    expect(CreateRequestFromTemplateSchema.parse(use())).toMatchObject({ send: true, signaturePage: false, extraPeople: [] });
    expect(wrong(CreateRequestFromTemplateSchema, use({ senderConfirmation: undefined }))).toEqual(['senderConfirmation']);
    expect(wrong(CreateRequestFromTemplateSchema, use({ people: [people[0], people[0]] }))).toEqual(['people.1.role']);
    expect(wrong(CreateRequestFromTemplateSchema, use({ extraPeople: [extra('witness'), extra('witness')] }))).toEqual(['extraPeople.1.key']);
    expect(wrong(CreateRequestFromTemplateSchema, use({ extraPeople: [extra('tenant')] }))).toEqual(['extraPeople.0.key']);
    expect(wrong(CreateRequestFromTemplateSchema, use({ extraPeople: Array.from({ length: 19 }, (_, i) => extra('e' + i)) }))).toEqual(['extraPeople']);
    const id = `tpl_${'a'.repeat(26)}`;
    for (const bad of [{}, { id, reference: 'lease' }, { id: documentId }, { reference: 'lease', version: 0 }, { id, version: 2 ** 31 }, 'lease'])
      expect(wrong(CreateRequestFromTemplateSchema, use({ template: bad }))).toEqual([expect.stringMatching(/^template/)]);
    // The office screens always say which version the person saw.
    const draft = { template: { id, version: 2 }, people, senderName: 'Example Ltd', title: 'Lease', message: '', expiresInDays: 14 };
    expect(wrong(OfficeTemplateDraftSchema, draft)).toEqual([]);
    expect(wrong(OfficeTemplateDraftSchema, { ...draft, template: { id } })).toEqual(['template.version']);
    expect(wrong(OfficeTemplateDraftSchema, { ...draft, send: true })).toEqual(['']);
  });
});

describe('signing', () => {
  const base = {
    consent: { version: '2026-12-31.v1', accepted: true },
    documentSha256: 'a'.repeat(64),
    printedDate:'2026-12-31 UTC',
  };

  it('accepts a drawn or a typed signature, and only a PNG', () => {
    const drawn = (imagePng: string) => ({ ...base, signature: { method: 'drawn', imagePng } });
    expect(SubmitSignatureSchema.safeParse(drawn('data:image/png;base64,iVBORw0KGgo=')).success).toBe(true);
    expect(SubmitSignatureSchema.safeParse(drawn('data:image/svg+xml;base64,PHN2Zz4=')).success).toBe(false);
    expect(
      SubmitSignatureSchema.safeParse({ ...base, signature: { method: 'typed', typedName: 'Ada Buyer' } }).success,
    ).toBe(true);
  });
});

describe('webhook addresses', () => {
  it('must use https', () => {
    const parse = (url: string) => CreateWebhookEndpointSchema.safeParse({ url, events: ['request.completed'] }).success;
    expect(parse('https://example.com/hook')).toBe(true);
    expect(parse('http://example.com/hook')).toBe(false);
    expect(parse('ftp://example.com/hook')).toBe(false);
  });
});

describe('routes', () => {
  it('are all different and use known path parameters', () => {
    const routes = [...Object.values(API_ROUTES), ...Object.values(LINK_ROUTES)];
    const signatures = routes.map((route) => `${route.method} ${route.path}`);
    expect(new Set(signatures).size).toBe(signatures.length);
    const parameters = new Set(routes.flatMap((route) => [...route.path.matchAll(/:(\w+)/g)].map((match) => match[1])));
    expect([...parameters].sort()).toEqual([...Object.keys(PATH_ID_KINDS), 'accountReference', 'file'].sort());
  });

  it('keep the link token out of the part of the address a server sees', () => {
    const url = new URL(pageUrl('https://sign.example.com', 'sign', 'req_1', 'secret-token'));
    expect(url.pathname + url.search).toBe('/sign/req_1');
    expect(new URLSearchParams(url.hash.slice(1)).get('t')).toBe('secret-token');
  });
});

describe('errors', () => {
  it('never show the underlying cause to the caller', () => {
    const error = new EsignError('internal_error', { cause: new Error('password=hunter2') });
    expect(JSON.stringify(error.toBody('r1'))).toBe(
      '{"error":{"code":"internal_error","message":"Something went wrong.","requestId":"r1"}}',
    );
  });
});
