import { monitorEventLoopDelay } from 'node:perf_hooks';
import { deflateSync } from 'node:zlib';
import { expect, it } from 'vitest';
import { CreateOfficeSessionSchema, CreateRequestFromTemplateSchema, CreateSignatureRequestSchema, CreateTemplateSchema, EsignError, LIMITS, SENDER_CONFIRMATION, ANSWERS_CONSENT_VERSION, type OfficeSessionService } from '../../contract/index.js';
import { apiKey, fixture, id, token } from './fixture.js';

// A body is read and checked while everybody else waits. So nobody can send one that takes long, with or without a login.
const doc = 'doc_' + 'a'.repeat(26), tpl = 'tpl_' + 'a'.repeat(26);
const senderConfirmation = { version: SENDER_CONFIRMATION.version, accepted: true, confirmedBy: '王'.repeat(200) };
const metadata = Object.fromEntries(Array.from({ length: LIMITS.metadataKeys }, (_, n) => [String(n).padEnd(64, '王'), '王'.repeat(500)]));
const signers = Array.from({ length: LIMITS.signers }, (_, n) => ({ key: String(n).padEnd(64, 'k'), name: '王'.repeat(200), email: `${'a'.repeat(60)}@${'b'.repeat(60)}.example`, order: 1 }));
const field = (n: number, signer: string) => ({ signer, type: 'signature', page: 1 + Math.floor(n / 100), x: 100.123456 * (n % 10) + 0.5, y: 60.123456 * (Math.floor(n / 10) % 10) + 0.5, width: 99.123456, height: 50.123456 });
const fields = (people: string[]) => Array.from({ length: LIMITS.fields }, (_, n) => field(n, people[n % people.length]!));
/** As PHP and Python write it, with every letter outside ASCII as a code of six. */
const escaped = (value: unknown) => JSON.stringify(value).replace(/[\u0080-\uffff]/g, letter => '\\u' + letter.charCodeAt(0).toString(16).padStart(4, '0'));
const post = (body: string, headers: Record<string, string> = {}) => ({ method: 'POST', body, headers: { 'content-type': 'application/json', 'idempotency-key': crypto.randomUUID(), ...headers } });
const key = { authorization: 'Bearer ' + apiKey };

it('takes the largest request and template that the rules allow', async () => {
  const f = await fixture();
  try {
    const whole = { title: '王'.repeat(200), senderName: '王'.repeat(200), message: '王'.repeat(2000), expiresInDays: 30 };
    const request = { ...whole, documentId: doc, signers, metadata, senderConfirmation, placement: { mode: 'fields', fields: fields(signers.map(signer => signer.key)) } };
    expect(CreateSignatureRequestSchema.safeParse(request).error?.issues).toBeUndefined();
    const roles = signers.map(({ key }) => ({ key, label: '王'.repeat(200), order: 1 }));
    // Half of the boxes and half of the texts, so that everything stands on its own place.
    const inputs = (signer: (n: number) => string, count: number) => Array.from({ length: count }, (_, n) => ({ signer: signer(n), key: 'i' + String(n).padEnd(63, 'k'), label: '王'.repeat(200), kind: 'text', required: true, size: 11.5, maxLength: 125,
      boxes: [0, 1].map(part => ({ page: 4, x: 90.123456 * part + 0.5, y: 13.123456 * n + 0.5, width: 80.123456, height: 13.001234 })) }));
    Object.assign(request.placement, { inputs: inputs(n => signers[n % signers.length]!.key, LIMITS.blanks) });
    expect(CreateSignatureRequestSchema.safeParse(request).error?.issues).toBeUndefined();
    const blanks = Array.from({ length: LIMITS.blanks }, (_, n) => ({ key: 'b' + String(n).padEnd(63, 'k'), label: '王'.repeat(200), kind: 'money', symbol: '€', required: true, size: 11.5,
      boxes: [0, 1].map(part => ({ page: 3, x: 90.123456 * part + 0.5, y: 12.123456 * n + 0.5, width: 80.123456, height: 12.01 })) }));
    const { senderName: _senderName, ...common } = whole;
    const template = { ...common, name: '王'.repeat(200), documentId: doc, roles, blanks: blanks.map(blank => ({ ...blank, size: 6 })), placement: { mode: 'fields', fields: fields(roles.map(role => role.key)) } };
    expect(CreateTemplateSchema.safeParse(template).error?.issues).toBeUndefined();
    const half = { ...template, blanks: template.blanks.slice(0, 25), placement: { ...template.placement, inputs: inputs(n => roles[n % roles.length]!.key, 25) } };
    expect(CreateTemplateSchema.safeParse(half).error?.issues).toBeUndefined();
    const people = signers.map(({ key, name, email }) => ({ role: key, name, email }));
    const values = Object.fromEntries(blanks.map(({ key }) => [key, '王'.repeat(LIMITS.valueChars / LIMITS.blanks)]));
    const use = { ...whole, template: { id: tpl, version: 1 }, people, extraPeople: [], signaturePage: true, values, metadata, senderConfirmation };
    expect(CreateRequestFromTemplateSchema.safeParse(use).error?.issues).toBeUndefined();
    // What the software knows can be longer than a name, and the person puts it right on the screen.
    const session = { person: { id: 'i'.repeat(128), name: '王'.repeat(200), email: signers[0]!.email }, role: 'sender', metadata };
    const ready = { ...session, start: { ...whole, template: { id: tpl, version: 1 }, people: signers.map(({ key }) => ({ role: key, name: '王'.repeat(300), email: '王'.repeat(300) })), values } };
    const own = { ...session, start: { ...whole, documentId: doc, signers, placement: request.placement } };
    for (const body of [ready, own]) expect(CreateOfficeSessionSchema.safeParse(body).error?.issues).toBeUndefined();
    for (const body of [request, template, half, use, ready, own]) {
      const sent = await f.call('/v1/signature-requests', post(escaped(body), key));
      // This address takes only the first. The others are refused for their fields, and not for their size.
      if (body === request) expect(sent.status).toBe(201);
      else expect((await sent.json()).error.issues.map((issue: { path: string }) => issue.path)).not.toContain('body');
    }
  } finally { await f.close(); }
});

it('counts the values before it makes anything from them, and never what stands inside a text', async () => {
  const f = await fixture();
  try {
    const refused = async (body: string, path = '/v1/signature-requests', headers: Record<string, string> = key) => {
      const response = await f.call(path, post(body, headers));
      expect(response.status).toBe(400);
      return (await response.json()).error as { code: string; issues: { path: string }[] };
    };
    const tooMany = '{"a":[' + '1,'.repeat(5000) + '1]}';
    expect((await refused(tooMany)).issues[0]!.path).toBe('body');
    expect((await refused('['.repeat(5001) + ']'.repeat(5001))).issues[0]!.path).toBe('body');
    expect((await refused('{"a":"' + 'x'.repeat(256 * 1024) + '"}')).issues[0]!.path).toBe('body');
    expect((await refused('{')).code).toBe('invalid_json');
    // A text that looks like many values, with quotes and backslashes in it, is one value.
    const text = JSON.stringify({ documentId: '\\",[{'.repeat(8000) + '\\' });
    expect((await refused(text)).issues.map(issue => issue.path)).toContain('documentId');
    // The same in another encoding would be counted wrong.
    const response = await fetch(f.baseUrl + '/v1/signature-requests', { ...post(''), body: Buffer.from(tooMany, 'utf16le'), headers: { ...key, 'content-type': 'application/json; charset=utf-16le', 'idempotency-key': 'other' } });
    expect([response.status, (await response.json() as { error: { issues: { path: string }[] } }).error.issues[0]!.path]).toEqual([400, 'body']);
    expect((await refused('{' + Array.from({ length: 4000 }, (_, n) => `"k${n}":1`).join() + '}')).issues).toHaveLength(50);
    expect(f.signing.createRequest).not.toHaveBeenCalled();
  } finally { await f.close(); }
});

it('keeps answering others while somebody sends the worst that is still read', async () => {
  const f = await fixture();
  const delay = monitorEventLoopDelay({ resolution: 1 });
  try {
    const many = (make: (n: number) => string, join = ',') => Array.from({ length: 4900 }, (_, n) => make(n)).join(join);
    const bodies = ['{' + many(n => `"${n}${'k'.repeat(40)}":1`) + '}', '{"metadata":{' + many(n => `"${n}${'王'.repeat(8)}":1`) + '}}', '{"signers":[' + many(() => '{}') + ']}',
      '{"placement":{"mode":"fields","fields":[' + many(() => '{}') + ']}}', '{"values":{' + many(n => `"${n}":${n}`) + '}}', '{"a":' + '['.repeat(4900) + ']'.repeat(4900) + '}'];
    const send = async (body: string) => { for (const path of ['/v1/signature-requests', '/v1/signature-requests/from-template', '/v1/webhook-endpoints']) expect((await f.call(path, post(body, key))).status).toBe(400); };
    await send('{}');
    delay.enable();
    for (const body of bodies) await send(body);
    delay.disable();
    // It was four seconds and more with two megabytes.
    expect(delay.max / 1e6).toBeLessThan(500);
  } finally { delay.disable(); await f.close(); }
});

it('takes almost nothing from a stranger who opens the office screens, and counts it', async () => {
  const office = { start: async () => { throw new EsignError('office_session_ended'); }, authenticate: async () => null } as unknown as OfficeSessionService;
  const f = await fixture(undefined, undefined, { office } as never);
  try {
    const start = (body: string) => f.call('/office/session', { method: 'POST', body, headers: { 'content-type': 'application/json' } });
    const large = await start(`{"code":"${'x'.repeat(1024)}"}`);
    expect([large.status, (await large.json()).error.issues[0].path]).toEqual([400, 'body']);
    for (const body of ['{', '{"code":1}', '{"other":1}']) expect((await start(body)).status).toBe(400);
    expect(f.counters.get('office-failed:127.0.0.1')).toBe(4);
    f.counters.set('office-failed:127.0.0.1', 1200);
    expect((await start('{')).status).toBe(429);
  } finally { await f.close(); }
});

it('takes the largest drawing where somebody signs, and nowhere else', async () => {
  const f = await fixture();
  try {
    const imagePng = ('data:image/png;base64,' + deflateSync(Buffer.alloc(0)).toString('base64').replace(/=/g, '')).padEnd(LIMITS.signatureImageChars, 'A');
    // The longest answers that a request can ask for, with every letter as a code of six.
    const answers = Object.fromEntries(Array.from({ length: LIMITS.blanks }, (_, n) => [String(n).padEnd(64, 'k'), '王'.repeat(LIMITS.printedChars / 8 / LIMITS.blanks)]));
    const body = escaped({ signature: { method: 'drawn', imagePng }, consent: { version: ANSWERS_CONSENT_VERSION, accepted: true }, documentSha256: 'a'.repeat(64), printedDate: '2026-01-01 UTC', answers, initials: '王'.repeat(5), earlierAnswersSha256: 'a'.repeat(64) });
    const link = (path: string) => f.call(path, post(body, { authorization: 'Bearer ' + token }));
    expect((await link(`/link/sign/${id}`)).status).toBe(204);
    expect(f.signing.submitSignature).toHaveBeenCalledTimes(1);
    expect((await link(`/link/sign/${id}/decline`)).status).toBe(400);
  } finally { await f.close(); }
});
