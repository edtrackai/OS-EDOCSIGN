import { expect, it } from 'vitest';
import { generateKeyPairSync, type X509Certificate } from 'node:crypto';
import { isLoopback } from '../../config/index.js';
import { readPdfSigning } from '../settings.js';
import { identity, keyPem, pem } from './certificates.js';

const root = identity('Example root', { kind: 'authority' }), seal = identity('Example seal', { issuer: root }), other = identity('Other');
const certificate = pem(seal, root), key = keyPem(seal), token = 'sixteen-letters-or-more';
const read = (settings: Parameters<typeof readPdfSigning>[0]) => readPdfSigning(settings, isLoopback);

it('reads a key file, and an outside signer', () => {
  expect(read({})).toBeUndefined();
  // Compose passes an empty text for what is not set.
  expect(read({ certificate: '', key: '', url: '', token: '', timestampUrl: '' })).toBeUndefined();
  expect(read({ certificate, key })).toMatchObject({ algorithm: 'ES256', timestampUrl: undefined });
  expect(read({ certificate, key })!.certificates.map(({ subject }: X509Certificate) => subject.split('CN=')[1])).toEqual(['Example seal', 'Example root']);
  expect(read({ certificate, url: 'https://signer.example.com/sign', token, timestampUrl: 'http://clock.example.com' })).toMatchObject({ signer: { url: 'https://signer.example.com/sign', token }, timestampUrl: 'http://clock.example.com/' });
  expect(read({ certificate, url: 'http://127.0.0.1:8790/', token })).toBeDefined();
  expect(read({ certificate: pem(identity('Large', { algorithm: 'RS256' })), url: 'https://signer.example.com', token })).toMatchObject({ algorithm: 'RS256' });
});

it('an expired certificate does not stop commands or the start', () => {
  const old = identity('Old', { from: -20, to: -10 });
  expect(read({ certificate: pem(old), key: keyPem(old) })).toBeDefined();
});

const small = identity('Small', { algorithm: 'RS256', bits: 1024 });
const withPassword = Buffer.from(generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase: 'secret' })).toString('base64');
it.each<[string, Parameters<typeof readPdfSigning>[0], string]>([
  ['a key alone', { key }, 'PDF_SIGNING_CERTIFICATE is required'],
  ['a timestamp server alone', { timestampUrl: 'https://clock.example.com' }, 'PDF_SIGNING_CERTIFICATE is required'],
  ['a certificate alone', { certificate }, 'Set either PDF_SIGNING_KEY or PDF_SIGNING_URL'],
  ['a key and an address', { certificate, key, url: 'https://signer.example.com', token }, 'Set either PDF_SIGNING_KEY or PDF_SIGNING_URL'],
  ['an address without a token', { certificate, url: 'https://signer.example.com' }, 'must be set together'],
  ['a token without an address', { certificate, key, token }, 'must be set together'],
  ['a short token', { certificate, url: 'https://signer.example.com', token: 'short' }, 'PDF_SIGNING_TOKEN must have'],
  ['a token with a line break', { certificate, url: 'https://signer.example.com', token: `${token}\n${token}` }, 'PDF_SIGNING_TOKEN must have'],
  ['an address without encryption', { certificate, url: 'http://signer.example.com', token }, 'PDF_SIGNING_URL must be an https address'],
  ['an address with a password', { certificate, url: 'https://me:secret@signer.example.com', token }, 'PDF_SIGNING_URL must be an https address'],
  ['a timestamp address that is none', { certificate, key, timestampUrl: 'clock' }, 'PDF_TIMESTAMP_URL must be an https address'],
  ['a certificate that is not in base64', { certificate: seal.certificate.toString(), key }, 'PDF_SIGNING_CERTIFICATE must be a PEM file in base64'],
  ['a damaged certificate', { certificate: Buffer.from('-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----').toString('base64'), key }, 'cannot be read'],
  ['a key as the certificate', { certificate: key, key }, 'must contain a certificate'],
  ['a chain in the wrong order', { certificate: pem(root, seal), key }, 'must have the signing certificate first'],
  ['a chain with a stranger', { certificate: pem(seal, other), key }, 'must have the signing certificate first'],
  ['too many certificates', { certificate: pem(...Array.from({ length: 120 }, () => other)), key: keyPem(other) }, 'is too large'],
  ['a small key', { certificate: pem(small), key: keyPem(small) }, 'RSA key of 2048 to 8192 bits'],
  ['another key', { certificate, key: keyPem(other) }, 'PDF_SIGNING_KEY does not belong to'],
  ['a key with a password', { certificate, key: withPassword }, 'without a password'],
])('refuses %s with a plain sentence', (_, settings, message) => {
  const error = (() => { try { read(settings); return undefined; } catch (error) { return error as Error; } })();
  expect(error?.message).toContain(message);
  for (const secret of [key, token, 'secret@']) expect(error?.message).not.toContain(secret);
});
