import { createHash, randomBytes, randomInt, sign } from 'node:crypto';
import { expect, it } from 'vitest';
import { engine, fixture } from '../../pdf/fixtures.js';
import { ALGORITHMS, issuerAndSerial, OID, readSignedData } from '../cms.js';
import { children, der, integer, octets, oid, readDer, sequence, setOf } from '../der.js';
import { readTimestamp, timestampRequest } from '../timestamp.js';
import { identity, type Identity } from './certificates.js';
import { opensslAccepts, signerFor, takeApart, withFiles } from './judge.js';
import { opensslTimestamp, serveOnce, type Answer } from './servers.js';

const root = identity('Example root', { kind: 'authority' });
const clockRoot = identity('Example clock root', { kind: 'authority' });
const clock = identity('Example clock', { algorithm: 'RS256', issuer: clockRoot, kind: 'timestamps' });
const signature = randomBytes(70);

it.each([['RS256', 'sha256'], ['RS256', 'sha512'], ['ES256', 'sha256'], ['ES384', 'sha384']] as const)('reads a timestamp that OpenSSL made with %s and %s', async (algorithm, digest) => {
  const question = timestampRequest(signature), server = identity('Example clock', { algorithm, issuer: clockRoot, kind: 'timestamps' });
  const answer = await opensslTimestamp(question.bytes, server, digest);
  const { token, time } = await readTimestamp(answer, signature, question.nonce);
  expect(Math.abs(time - Date.now())).toBeLessThan(60_000);
  await withFiles({ token, signature, root: clockRoot.certificate.toString() }, (path, openssl) =>
    openssl('ts', '-verify', '-token_in', '-in', path('token'), '-data', path('signature'), '-CAfile', path('root')));
}, 20_000);

it('puts the timestamp into the finished PDF, and the signature stays good', async () => {
  const asked: string[] = [];
  const server = await serveOnce(async (request, body, response) => { asked.push(request.headers['content-type']!); response.end(await opensslTimestamp(body, clock)); });
  try {
    const signer = signerFor([identity('Example seal', { issuer: root })], { timestampUrl: server.url });
    const files = await engine.seal(await fixture(), { signer, signedAt: new Date().toISOString() });
    for (const pdf of [files.sealed, files.certificate]) {
      expect(await opensslAccepts(pdf, root)).toBe(true);
      expect(takeApart(pdf).signature.includes(OID.timestamp)).toBe(true);
    }
    expect(asked).toEqual(['application/timestamp-query', 'application/timestamp-query']);
  } finally { await server.close(); }
}, 30_000);

it('refuses a timestamp about something else, one that answers another question, and a refusal', async () => {
  const question = timestampRequest(signature), other = timestampRequest(signature), answer = await opensslTimestamp(question.bytes, clock);
  await expect(readTimestamp(answer, randomBytes(70), question.nonce)).rejects.toThrow('About something else');
  await expect(readTimestamp(answer, signature, other.nonce)).rejects.toThrow('Answers another question');
  await expect(readTimestamp(sequence(sequence(integer(2))), signature, question.nonce)).rejects.toThrow('Refused');
  await expect(readTimestamp(sequence(sequence(integer(2)), children(readDer(answer))[1]!.bytes), signature, question.nonce)).rejects.toThrow('Refused');
  await expect(readTimestamp(sequence(sequence(integer(0))), signature, question.nonce)).rejects.toThrow();
});

/** A timestamp made here, to say things that OpenSSL would not. */
function homemade(question: Buffer, server: Identity, time = new Date(), more: Buffer[] = []) {
  const [, imprint, nonce] = children(readDer(question));
  const content = sequence(integer(1), oid('1.2.3.4.1'), imprint!.bytes, integer(7),
    der(0x18, Buffer.from(time.toISOString().replace(/\D/g, '').slice(0, 14) + 'Z')), nonce!.bytes);
  const info = oid('1.2.840.113549.1.9.16.1.4'), sha256 = sequence(oid('2.16.840.1.101.3.4.2.1'));
  const attributes = setOf(sequence(OID.contentType, setOf(info)), sequence(OID.messageDigest, setOf(octets(createHash('sha256').update(content).digest()))));
  const inPlace = Buffer.from(attributes); inPlace[0] = 0xa0;
  const signer = sequence(integer(1), issuerAndSerial(server.certificate.raw), sha256, inPlace, ALGORITHMS[server.algorithm].signature, octets(sign('sha256', attributes, server.key)));
  const token = sequence(OID.signedData, der(0xa0, sequence(integer(3), setOf(sha256), sequence(info, der(0xa0, octets(content))), der(0xa0, server.certificate.raw, ...more), setOf(signer))));
  return sequence(sequence(integer(0)), token);
}

it('refuses a server whose certificate is not for timestamps or was not valid at that time', async () => {
  const { nonce, bytes } = timestampRequest(signature);
  const accepted = (server: Identity, time?: Date) => readTimestamp(homemade(bytes, server, time), signature, nonce);
  await accepted(clock);
  await expect(accepted(identity('Not a clock'))).rejects.toThrow('No certificate fits');
  await expect(accepted(identity('Old clock', { kind: 'timestamps', from: -20, to: -10 }))).rejects.toThrow('No certificate fits');
  await expect(accepted(clock, new Date(Date.now() + 400 * 86_400_000))).rejects.toThrow('No certificate fits');
  await expect(accepted({ ...clock, key: identity('Another', { algorithm: 'RS256' }).key })).rejects.toThrow('No certificate fits');
});

it('refuses every change inside what the server signed, and survives every other change', async () => {
  const question = timestampRequest(signature), answer = await opensslTimestamp(question.bytes, clock);
  const signed = readSignedData(children(readDer(answer))[1]!.bytes);
  const attributes = Buffer.from(signed.attributes.subarray(1));
  const parts = [signed.content!, attributes, signed.signature].map(part => { const from = answer.indexOf(part); expect(from).toBeGreaterThan(0); return [from, from + part.length] as const; });
  for (const [from, to] of parts) for (let at = from; at < to; at++) {
    const changed = Buffer.from(answer); changed[at]! ^= 1 << randomInt(8);
    await expect(readTimestamp(changed, signature, question.nonce), `byte ${at}`).rejects.toThrow();
  }
  for (let round = 0; round < 1500; round++) {
    let changed = Buffer.from(answer);
    for (let times = randomInt(1, 4); times; times--) changed[randomInt(changed.length)] = randomInt(256);
    if (round % 3 === 0) changed = changed.subarray(0, randomInt(changed.length));
    await readTimestamp(changed, signature, question.nonce).catch(error => expect(error).toBeInstanceOf(Error));
  }
}, 60_000);

it.each<[string, string, Answer]>([
  ['says nothing', 'EPDF_TIMESTAMP_UNREACHED', () => {}],
  ['stops in the middle', 'EPDF_TIMESTAMP_UNREACHED', (_, __, response) => { response.writeHead(200); response.write('0'); }],
  ['fails', 'EPDF_TIMESTAMP_UNREACHED', (_, __, response) => response.writeHead(502).end()],
  ['refuses', 'EPDF_TIMESTAMP_REFUSED', (_, __, response) => response.writeHead(403).end()],
  ['sends the caller elsewhere', 'EPDF_TIMESTAMP_REFUSED', (_, __, response) => response.writeHead(302, { location: '/' }).end()],
  ['sends a page', 'EPDF_TIMESTAMP_ANSWER', (_, __, response) => response.end('<html>')],
  ['sends nothing', 'EPDF_TIMESTAMP_ANSWER', (_, __, response) => response.end()],
  ['sends without end', 'EPDF_TIMESTAMP_ANSWER', (_, __, response) => { const more = () => { if (!response.destroyed) response.write(Buffer.alloc(65_536), more); }; more(); }],
])('makes no PDF when the timestamp server %s', async (_, code, answer) => {
  const server = await serveOnce(answer);
  try {
    const signer = signerFor([identity('Example seal')], { timestampUrl: server.url }, 500);
    await expect(signer.trial()).rejects.toMatchObject({ code: 'unavailable', cause: { code } });
  } finally { await server.close(); }
});

it('refuses a time at which the signing certificate was not valid', async () => {
  const server = await serveOnce(async (_, body, response) => response.end(await opensslTimestamp(body, clock)));
  try {
    const signer = signerFor([identity('Example seal', { from: 2, to: 20 })], { timestampUrl: server.url });
    await expect(signer.trial()).rejects.toMatchObject({ cause: { code: 'EPDF_TIMESTAMP_ANSWER' } });
  } finally { await server.close(); }
});

it('refuses a time that is far from the clock of the service, in both directions', async () => {
  const steady = identity('Steady clock', { kind: 'timestamps', from: -500, to: 500 }), minute = 60_000;
  let away = 0;
  const server = await serveOnce((_, body, response) => response.end(homemade(body, steady, new Date(Date.now() + away))));
  try {
    const signer = signerFor([identity('Example seal', { from: -500, to: 500 })], { timestampUrl: server.url });
    for (away of [0, -9 * minute, 9 * minute]) await signer.trial();
    for (away of [-11 * minute, 11 * minute, -200 * 1440 * minute, 400 * 1440 * minute])
      await expect(signer.trial(), `${away} ms away`).rejects.toMatchObject({ cause: { code: 'EPDF_TIMESTAMP_ANSWER' } });
  } finally { await server.close(); }
});

it('finds out at the start that the answers of a timestamp server are too large for the place', async () => {
  let more: Buffer[] = [];
  const server = await serveOnce((_, body, response) => response.end(homemade(body, clock, new Date(), more)));
  try {
    const signer = signerFor([identity('Example seal')], { timestampUrl: server.url });
    await signer.trial();
    more = Array.from({ length: 40 }, () => Buffer.from(clockRoot.certificate.raw));
    await expect(signer.trial()).rejects.toMatchObject({ cause: { code: 'EPDF_SIGNATURE_TOO_LARGE' } });
  } finally { await server.close(); }
});
