import { randomInt } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { expect, it } from 'vitest';
import { createLogger } from '../../config/logger.js';
import { engine, fixture } from '../../pdf/fixtures.js';
import { createPdfSigner } from '../index.js';
import { der, DerError, octets } from '../der.js';
import { readPdfSigning } from '../settings.js';
import { startPdfSigner } from '../start.js';
import { checkUse, SELF_MADE } from '../usage.js';
import { extension, identity, keyPem, pem } from './certificates.js';
import { bits, constraints, keyUsage, kinds, purposes } from './kinds.js';
import { takeApart, withFiles } from './judge.js';

const use = (extensions: Buffer[]) => { const it = identity('Example', { extensions }); return readPdfSigning({ certificate: pem(it), key: keyPem(it) }, () => false); };

it.each(kinds)('answers $ours to a certificate for: $name', async ({ extensions, ours, unsure = [], warned = false }) => {
  if (ours === 'no') {
    // The message says what to do.
    expect(() => use(extensions)).toThrow(/CA:TRUE|neither digitalSignature nor nonRepudiation|only for something else/);
    expect(() => use(extensions)).toThrow(SELF_MADE);
    return;
  }
  const lines: { message: string; purpose?: string }[] = [];
  (await startPdfSigner(use(extensions)!, createLogger(line => lines.push(JSON.parse(line) as typeof lines[number])))).stop();
  expect(lines.filter(({ message }) => message === 'pdf_signing_certificate_unknown_purpose').map(({ purpose }) => purpose)).toEqual(unsure);
  expect(lines.some(({ message }) => message === 'pdf_signing_certificate_without_non_repudiation')).toBe(warned);
  expect(lines).toHaveLength(unsure.length + Number(warned));
});

it('takes "no authority" also when it is said in the long way', () => {
  expect(use([constraints(der(0x01, Buffer.from([0])))])).toBeDefined();
});

it.each<[string, Buffer[]]>([
  ['twice', [keyUsage(bits(6, 0xc0)), keyUsage(bits(5, 0x20))]],
  ['as another type', [keyUsage(octets(Buffer.from([0xc0])))]],
  ['with something after it', [extension('2.5.29.15', Buffer.concat([bits(6, 0xc0), Buffer.from([5, 0])]))]],
  ['cut off', [extension('2.5.29.15', Buffer.from([3, 2, 6]))]],
  ['with an impossible number of unused bits', [keyUsage(bits(9, 0xc0))]],
  ['empty', [extension('2.5.29.37', Buffer.alloc(0))]],
  ['without any purpose in it', [purposes()]],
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
  const { raw } = identity('Example', { extensions: [constraints(), keyUsage(bits(6, 0xc0)), purposes('1.3.6.1.5.5.7.3.1', '1.3.6.1.4.1.99999.7')] }).certificate;
  for (let round = 0; round < 5000; round++) {
    const bad = Buffer.from(raw);
    for (let times = randomInt(1, 4); times; times--) bad[randomInt(bad.length)] = randomInt(256);
    try { expect(checkUse(bad).unsure).toBeInstanceOf(Array); }
    catch (error) { expect(error).toBeInstanceOf(DerError); }
  }
});
