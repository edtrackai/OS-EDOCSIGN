import { createHash, randomBytes, randomInt, sign } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { expect, it } from 'vitest';
import { createLogger } from '../../config/logger.js';
import { engine, fixture } from '../../pdf/fixtures.js';
import { ALGORITHMS } from '../cms.js';
import { startPdfSigner } from '../start.js';
import { identity, type Identity } from './certificates.js';
import { opensslAccepts, signerFor } from './judge.js';
import { serveOnce, type Answer } from './servers.js';

const token = 'a-token-of-the-test-run';
const root = identity('Example root', { kind: 'authority' });
const at = (url: string) => ({ signer: { url, token } });

/** A key that only signs a hash, as hardware does. `privateEncrypt` would need the padding by hand, so OpenSSL does both. */
async function signHash({ key }: Identity, digest: Buffer, hash: string): Promise<Buffer> {
  const { withFiles } = await import('./judge.js'), { readFile } = await import('node:fs/promises');
  return withFiles({ key: key.export({ type: 'pkcs8', format: 'pem' }) as string, digest }, async (path, openssl) => {
    await openssl('pkeyutl', '-sign', '-inkey', path('key'), '-in', path('digest'), '-pkeyopt', `digest:${hash}`, '-out', path('signature'));
    return readFile(path('signature'));
  });
}
/** The other way to write an ECDSA signature: both numbers side by side. */
function sideBySide(der: Buffer, half: number): Buffer {
  const read = (from: number) => { const length = der[from + 1]!; return { next: from + 2 + length, value: Buffer.concat([Buffer.alloc(half), der.subarray(from + 2, from + 2 + length)]).subarray(-half) }; };
  const r = read(2), s = read(r.next);
  return Buffer.concat([r.value, s.value]);
}

it.each([['RS256', false], ['ES256', false], ['ES256', true], ['ES384', false], ['ES384', true]] as const)('signs through an outside signer with %s (numbers side by side: %s)', async (algorithm, raw) => {
  const seal = identity('Example seal', { algorithm, issuer: root }), { hash } = ALGORITHMS[algorithm], questions: unknown[] = [];
  const server = await serveOnce(async (request, body, response) => {
    const question = JSON.parse(body.toString()) as { algorithm: string; digest: string };
    questions.push({ method: request.method, type: request.headers['content-type'], who: request.headers.authorization, fields: Object.keys(question), algorithm: question.algorithm });
    const signature = await signHash(seal, Buffer.from(question.digest, 'base64'), hash);
    response.end(JSON.stringify({ signature: (raw ? sideBySide(signature, hash === 'sha384' ? 48 : 32) : signature).toString('base64') }));
  });
  try {
    const files = await engine.seal(await fixture(), { signer: signerFor([seal], at(server.url)), signedAt: new Date().toISOString() });
    expect(await opensslAccepts(files.sealed, root)).toBe(true);
    expect(await opensslAccepts(files.certificate, root)).toBe(true);
    const question = { method: 'POST', type: 'application/json', who: `Bearer ${token}`, fields: ['algorithm', 'digest'], algorithm };
    expect(questions).toEqual([question, question]);
  } finally { await server.close(); }
}, 30_000);

const json = (value: unknown): Answer => (_, __, response) => response.end(JSON.stringify(value));
it.each<[string, string, Answer]>([
  ['says nothing', 'EPDF_SIGNER_UNREACHABLE', () => {}],
  ['stops in the middle', 'EPDF_SIGNER_UNREACHABLE', (_, __, response) => { response.writeHead(200); response.write('{'); }],
  ['hangs up', 'EPDF_SIGNER_UNREACHABLE', request => request.socket.destroy()],
  ['fails', 'EPDF_SIGNER_UNREACHABLE', (_, __, response) => response.writeHead(500).end()],
  ['does not accept the token', 'EPDF_SIGNER_REFUSED', (_, __, response) => response.writeHead(401).end()],
  ['sends the caller elsewhere', 'EPDF_SIGNER_REFUSED', (_, __, response) => response.writeHead(307, { location: 'http://127.0.0.1:9/' }).end()],
  ['sends a page', 'EPDF_SIGNER_ANSWER', (_, __, response) => response.end('<html>')],
  ['sends no signature', 'EPDF_SIGNER_ANSWER', json({})],
  ['sends something that is not base64', 'EPDF_SIGNER_ANSWER', json({ signature: '!' })],
  ['sends a huge signature', 'EPDF_SIGNER_ANSWER', json({ signature: 'A'.repeat(4000) })],
  ['sends without end', 'EPDF_SIGNER_ANSWER', (_, __, response) => { const more = () => { if (!response.destroyed) response.write(' '.repeat(65_536), more); }; more(); }],
  ['signs with another key', 'EPDF_SIGNATURE_WRONG', json({ signature: sign('sha256', Buffer.from('x'), identity('Another').key).toString('base64') })],
  ['sends two zeros as its numbers', 'EPDF_SIGNATURE_WRONG', json({ signature: Buffer.alloc(64).toString('base64') })],
])('makes no PDF when the outside signer %s', async (_, code, answer) => {
  const server = await serveOnce(answer);
  try {
    const error = await signerFor([identity('Example seal')], at(server.url), 500).trial().then(() => undefined, (error: unknown) => error);
    expect(error).toMatchObject({ code: 'unavailable', cause: { code } });
    const lines: string[] = [];
    createLogger(line => lines.push(line)).warn('job_retry', { error });
    expect(JSON.parse(lines[0]!)).toMatchObject({ code: 'unavailable', cause: { code } });
    expect(lines[0]).not.toContain(token);
    expect(lines[0]).not.toContain(server.url);
  } finally { await server.close(); }
});

it('accepts no generated answer', async () => {
  let answer = '';
  const server = await serveOnce((_, __, response) => response.end(answer)), signer = signerFor([identity('Example seal')], at(server.url), 2000);
  const values: (() => unknown)[] = [() => null, () => randomInt(1000), () => [], () => ({}), () => 'text', () => randomBytes(randomInt(1, 200)).toString('base64'), () => randomBytes(64).toString('base64'),
    () => Buffer.concat([Buffer.from([0x30, 0x44, 2, 0x20]), randomBytes(32), Buffer.from([2, 0x20]), randomBytes(32)]).toString('base64')];
  try {
    for (let round = 0; round < 300; round++) {
      const value = values[randomInt(values.length)]!();
      answer = round % 5 ? JSON.stringify(round % 7 ? { signature: value } : value) : randomBytes(randomInt(300)).toString('latin1');
      await expect(signer.trial(), answer).rejects.toMatchObject({ code: 'unavailable', cause: { code: expect.stringMatching(/^EPDF_(?:SIGNER_ANSWER|SIGNATURE_WRONG)$/) } });
    }
  } finally { await server.close(); }
}, 30_000);

it('stops waiting when the job is cancelled', async () => {
  const server = await serveOnce(() => {});
  try {
    const signer = signerFor([identity('Example seal')], at(server.url)), input = await fixture(), stop = new AbortController();
    const work = engine.seal(input, { signer, signedAt: new Date().toISOString(), signal: stop.signal });
    setTimeout(() => stop.abort(new Error('Cancelled')), 2500);
    await expect(work).rejects.toThrow('Cancelled');
  } finally { await server.close(); }
}, 15_000);

it('stops the start only when the outside signer has another key', async () => {
  const seal = identity('Example seal', { to: 20 }), lines: string[] = [], logger = createLogger(line => lines.push(line));
  const start = (url: string) => startPdfSigner({ certificates: [seal.certificate], algorithm: 'ES256', timestampUrl: undefined, ...at(url) }, logger);
  const wrong = await serveOnce(json({ signature: sign('sha256', Buffer.from('x'), seal.key).toString('base64') }));
  try { await expect(start(wrong.url)).rejects.toThrow('The signer at PDF_SIGNING_URL does not use the key that belongs to PDF_SIGNING_CERTIFICATE'); }
  finally { await wrong.close(); }
  lines.length = 0;
  (await start(wrong.url)).stop();
  expect(lines.map(line => JSON.parse(line) as object)).toEqual([
    expect.objectContaining({ level: 'warn', message: 'pdf_signing_certificate_expires_soon', count: 19 }),
    expect.objectContaining({ level: 'warn', message: 'pdf_signing_trial_failed', cause: expect.objectContaining({ code: 'EPDF_SIGNER_UNREACHABLE' }) }),
  ]);
});

it('the example for Google Cloud KMS fits', async () => {
  const { createAdapter } = await import(new URL('../../../examples/pdf-signer/google-kms.mjs', import.meta.url).href) as typeof import('../../../examples/pdf-signer/google-kms.mjs');
  const seal = identity('Example seal', { algorithm: 'RS256' }), asked: string[] = [];
  const google = (async (url: string, options: RequestInit) => {
    asked.push(url);
    if (url.startsWith('http://metadata.')) return Response.json({ access_token: 'google-token' });
    expect(options.headers).toMatchObject({ authorization: 'Bearer google-token' });
    const { digest } = JSON.parse(options.body as string) as { digest: { sha256: string } };
    return Response.json({ signature: (await signHash(seal, Buffer.from(digest.sha256, 'base64'), 'sha256')).toString('base64') });
  }) as typeof fetch;
  const server = createAdapter({ token, keyVersion: 'projects/example/cryptoKeyVersions/1', call: google });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  try {
    await signerFor([seal], at(url)).trial();
    expect(asked.at(-1)).toBe('https://cloudkms.googleapis.com/v1/projects/example/cryptoKeyVersions/1:asymmetricSign');
    await expect(signerFor([seal], { signer: { url, token: 'another-token-entirely' } }).trial()).rejects.toMatchObject({ cause: { code: 'EPDF_SIGNER_REFUSED' } });
    const ask = (body: string) => fetch(url, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body }).then(response => response.status);
    expect(await ask('no')).toBe(400);
    expect(await ask(JSON.stringify({ algorithm: 'constructor', digest: '' }))).toBe(400);
    expect(await ask(JSON.stringify({ algorithm: 'RS256', digest: createHash('sha1').update('').digest('base64') }))).toBe(400);
    expect(await ask(' '.repeat(2000))).toBe(413);
  } finally { await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); }); }
});
