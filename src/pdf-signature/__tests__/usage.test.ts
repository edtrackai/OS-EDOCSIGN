import { randomInt } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { expect, it } from 'vitest';
import { engine, fixture } from '../../pdf/fixtures.js';
import { createPdfSigner } from '../index.js';
import { der, DerError, octets, oid, sequence } from '../der.js';
import { readPdfSigning } from '../settings.js';
import { SELF_MADE, wrongUse } from '../usage.js';
import { extension, identity, keyPem, pem } from './certificates.js';
import { takeApart, withFiles } from './judge.js';

const bits = (unused: number, ...bytes: number[]) => der(0x03, Buffer.from([unused, ...bytes]));
const keyUsage = (value: Buffer) => extension('2.5.29.15', value);
const purposes = (...names: string[]) => extension('2.5.29.37', sequence(...names.map(oid)));
const constraints = (...parts: Buffer[]) => extension('2.5.29.19', sequence(...parts));
const website = '1.3.6.1.5.5.7.3.1', visitor = '1.3.6.1.5.5.7.3.2', programs = '1.3.6.1.5.5.7.3.3', timestamps = '1.3.6.1.5.5.7.3.8';
const use = (extensions: Buffer[]) => { const it = identity('Example', { extensions }); return readPdfSigning({ certificate: pem(it), key: keyPem(it) }, () => false); };

it.each<[string, Buffer[]]>([
  ['signatures and contents', [constraints(), keyUsage(bits(6, 0xc0))]],
  ['signatures only', [keyUsage(bits(7, 0x80))]],
  ['contents only', [keyUsage(bits(6, 0x40))]],
  ['documents', [keyUsage(bits(6, 0xc0)), purposes('1.3.6.1.5.5.7.3.36')]],
  ['documents, as Adobe names them', [purposes('1.2.840.113583.1.1.5')]],
  ['email and visitors of websites', [keyUsage(bits(5, 0xe0)), purposes(visitor, '1.3.6.1.5.5.7.3.4')]],
  ['everything', [purposes('2.5.29.37.0')]],
  ['nothing in particular', []],
  ['no authority, said in the long way', [constraints(der(0x01, Buffer.from([0])))]],
])('takes a certificate for %s', (_, extensions) => { expect(use(extensions)).toBeDefined(); });

it.each<[string, Buffer[], string]>([
  ['key encryption', [keyUsage(bits(5, 0x20))], 'neither digitalSignature nor nonRepudiation'],
  ['no use at all', [keyUsage(bits(0))], 'neither digitalSignature nor nonRepudiation'],
  ['websites', [keyUsage(bits(5, 0xa0)), purposes(website, visitor)], 'only for something else'],
  ['programs', [keyUsage(bits(7, 0x80)), purposes(programs)], 'only for something else'],
  ['timestamps', [keyUsage(bits(6, 0xc0)), purposes(timestamps)], 'only for something else'],
  ['an authority', [constraints(der(0x01, Buffer.from([0xff]))), keyUsage(bits(0, 0xc6))], 'CA:TRUE'],
  ['an authority without a usage', [constraints(der(0x01, Buffer.from([0xff])))], 'CA:TRUE'],
])('refuses a certificate for %s, and says what to do', (_, extensions, reason) => {
  expect(() => use(extensions)).toThrow(reason);
  expect(() => use(extensions)).toThrow(SELF_MADE);
});

it.each<[string, Buffer[]]>([
  ['twice', [keyUsage(bits(6, 0xc0)), keyUsage(bits(5, 0x20))]],
  ['as another type', [keyUsage(octets(Buffer.from([0xc0])))]],
  ['with something after it', [extension('2.5.29.15', Buffer.concat([bits(6, 0xc0), Buffer.from([5, 0])]))]],
  ['cut off', [extension('2.5.29.15', Buffer.from([3, 2, 6]))]],
  ['with an impossible number of unused bits', [keyUsage(bits(9, 0xc0))]],
  ['empty', [extension('2.5.29.37', Buffer.alloc(0))]],
])('refuses an extension that comes %s', (_, extensions) => {
  expect(() => use(extensions)).toThrow('PDF_SIGNING_CERTIFICATE contains');
});

it('refuses the certificate that OpenSSL makes without any advice, which is an authority of its own', () =>
  withFiles({ config: '[req]\nprompt=no\ndistinguished_name=n\nx509_extensions=v3_ca\n[n]\nCN=Example\n[v3_ca]\nbasicConstraints=critical,CA:true\n' }, async (path, openssl) => {
    await openssl('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-config', path('config'), '-keyout', path('key'), '-out', path('certificate'));
    const [certificate, key] = await Promise.all(['certificate', 'key'].map(async name => (await readFile(path(name))).toString('base64')));
    expect(() => readPdfSigning({ certificate, key }, () => false)).toThrow('CA:TRUE');
  }), 20_000);

it('the command of the guide makes a certificate that works', async () => {
  expect(await readFile('docs/operators.md', 'utf8')).toContain(SELF_MADE);
  await withFiles({}, async (path, openssl) => {
    const words = SELF_MADE.split(' ').slice(1).map(word => word.startsWith('seal.') ? path(word) : word);
    await openssl(...words);
    const [certificate, key] = await Promise.all(['seal.pem', 'seal.key'].map(async name => (await readFile(path(name))).toString('base64')));
    const signer = createPdfSigner(readPdfSigning({ certificate, key }, () => false)!);
    const { sealed } = await engine.seal(await fixture(), { signer, signedAt: new Date().toISOString() });
    const { signature, content } = takeApart(sealed), { writeFile } = await import('node:fs/promises');
    await writeFile(path('signature'), signature.subarray(0, 4 + signature.readUInt16BE(2)));
    await writeFile(path('content'), content);
    await openssl('cms', '-verify', '-binary', '-cades', '-inform', 'DER', '-in', path('signature'), '-content', path('content'), '-CAfile', path('seal.pem'), '-purpose', 'any', '-out', path('out'));
  });
}, 30_000);

it('survives every generated change of the extensions', () => {
  const { raw } = identity('Example', { extensions: [constraints(), keyUsage(bits(6, 0xc0)), purposes(website, '1.3.6.1.5.5.7.3.36')] }).certificate;
  for (let round = 0; round < 5000; round++) {
    const bad = Buffer.from(raw);
    for (let times = randomInt(1, 4); times; times--) bad[randomInt(bad.length)] = randomInt(256);
    try { expect(['string', 'undefined']).toContain(typeof wrongUse(bad)); }
    catch (error) { expect(error).toBeInstanceOf(DerError); }
  }
});
