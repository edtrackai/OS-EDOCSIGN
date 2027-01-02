import { describe, expect, it } from 'vitest';
import {
  API_ROUTES,
  CreateSignatureRequestSchema,
  CreateWebhookEndpointSchema,
  EsignError,
  LINK_ROUTES,
  PATH_ID_KINDS,
  SENDER_CONFIRMATION,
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
