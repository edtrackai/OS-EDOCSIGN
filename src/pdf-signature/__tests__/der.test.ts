import { randomBytes, randomInt, X509Certificate } from 'node:crypto';
import { expect, it } from 'vitest';
import { issuerAndSerial, readSignedData, signedAttributes, signedData } from '../cms.js';
import { children, der, DerError, integer, octets, oid, readDer, sequence, setOf } from '../der.js';
import { identity } from './certificates.js';
import { withFiles } from './judge.js';

it('writes what the standard says', () => {
  expect(oid('1.2.840.113549.1.9.16.2.47').toString('hex')).toBe('060b2a864886f70d010910022f');
  expect(oid('2.16.840.1.101.3.4.2.1').toString('hex')).toBe('0609608648016503040201');
  expect(integer(Buffer.from([0, 0, 0x80])).toString('hex')).toBe('02020080');
  expect(integer(Buffer.from([0, 0])).toString('hex')).toBe('020100');
  expect(setOf(octets(Buffer.from([2])), octets(Buffer.from([1]))).toString('hex')).toBe('3106040101040102');
  for (const [length, head] of [[127, '047f'], [128, '048180'], [255, '0481ff'], [256, '04820100'], [65_536, '0483010000']] as const)
    expect(octets(Buffer.alloc(length)).subarray(0, head.length / 2).toString('hex')).toBe(head);
});

it.each([
  ['nothing', ''], ['only a tag', '30'], ['a length that is missing', '3081'], ['a length of unknown size', '3080'], ['more than there is', '300501'],
  ['a long length that could be short', '30810101'], ['a length that starts with zero', `30820080${'00'.repeat(128)}`], ['five bytes of length', '3085000000000000'],
  ['something after the end', '05000500'], ['a tag of several bytes', '1f810100'],
])('refuses %s', (_, hex) => { expect(() => readDer(Buffer.from(hex, 'hex'))).toThrow(DerError); });

it('reads back what it wrote, and only fails in one way on everything else', () => {
  const make = (depth: number): Buffer => depth === 0 || randomInt(3) === 0 ? octets(randomBytes(randomInt(300))) : sequence(...Array.from({ length: randomInt(4) }, () => make(depth - 1)));
  const walk = (bytes: Buffer): void => { const item = readDer(bytes); if (item.tag & 0x20) for (const child of children(item)) walk(child.bytes); };
  const again = (bytes: Buffer): Buffer => { const item = readDer(bytes); return item.tag & 0x20 ? der(item.tag, ...children(item).map(child => again(child.bytes))) : der(item.tag, item.body); };
  for (let round = 0; round < 3000; round++) {
    const good = make(4);
    expect(again(good).equals(good)).toBe(true);
    const bad = Buffer.from(good);
    bad[randomInt(bad.length)] = randomInt(256);
    try { walk(bad); expect(again(bad).equals(bad)).toBe(true); }
    catch (error) { expect(error).toBeInstanceOf(DerError); }
  }
});

it('reads the largest permitted input quickly', () => {
  const many = sequence(...Array.from({ length: 16_000 }, () => Buffer.from([5, 0])));
  const started = performance.now();
  expect(children(readDer(many))).toHaveLength(16_000);
  expect(performance.now() - started).toBeLessThan(100);
});

it('takes issuer and serial number from a certificate as they are written', async () => {
  const { certificate } = identity('Example', { issuer: identity('Example root', { kind: 'authority' }) });
  const [issuer, serial] = children(readDer(issuerAndSerial(certificate.raw)));
  expect(serial!.body.toString('hex').toUpperCase()).toBe(certificate.serialNumber);
  expect(new X509Certificate(certificate.raw).raw.includes(issuer!.bytes)).toBe(true);
  await withFiles({ certificate: certificate.toString() }, async (path, openssl) => {
    expect((await openssl('x509', '-in', path('certificate'), '-noout', '-issuer')).stdout).toContain('Example root');
  });
});

it('survives every generated change of a signature', () => {
  const { certificate } = identity('Example');
  const good = signedData([certificate.raw], 'ES256', signedAttributes(certificate.raw, randomBytes(32)), randomBytes(70));
  expect(readSignedData(good).certificates[0]!.equals(certificate.raw)).toBe(true);
  for (let round = 0; round < 5000; round++) {
    const bad = Buffer.from(good);
    for (let times = randomInt(1, 4); times; times--) bad[randomInt(bad.length)] = randomInt(256);
    try { readSignedData(bad.subarray(0, round % 4 ? bad.length : randomInt(bad.length))); }
    catch (error) { expect(error).toBeInstanceOf(Error); }
  }
});
