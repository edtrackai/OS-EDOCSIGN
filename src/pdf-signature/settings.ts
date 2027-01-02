import { createPrivateKey, X509Certificate, type KeyObject } from 'node:crypto';
import type { Algorithm } from './cms.js';
import { checkUse, SELF_MADE } from './usage.js';

export interface PdfSigningSettings {
  /** The signing certificate first, then the ones that vouch for it. */
  certificates: X509Certificate[];
  algorithm: Algorithm;
  signer: { key: KeyObject } | { url: string; token: string };
  timestampUrl: string | undefined;
}

const PEM_CERTIFICATE = /-----BEGIN CERTIFICATE-----[A-Za-z0-9+/=\s]+-----END CERTIFICATE-----/g;
const LARGEST_CHAIN = 32 * 1024;

function pem(name: string, value: string): string {
  const text = Buffer.from(value, 'base64').toString('latin1');
  if (!text.includes('-----BEGIN ')) throw new Error(`${name} must be a PEM file in base64 on one line`);
  return text;
}

function algorithmOf(certificate: X509Certificate): Algorithm {
  const { asymmetricKeyType: type, asymmetricKeyDetails: details } = certificate.publicKey;
  const bits = details?.modulusLength ?? 0;
  if (type === 'rsa' && bits >= 2048 && bits <= 8192) return 'RS256';
  if (type === 'ec' && details?.namedCurve === 'prime256v1') return 'ES256';
  if (type === 'ec' && details?.namedCurve === 'secp384r1') return 'ES384';
  throw new Error('PDF_SIGNING_CERTIFICATE must be for an RSA key of 2048 to 8192 bits or an EC key on P-256 or P-384');
}

function assertMaySign(certificate: X509Certificate): void {
  let wrong: string | undefined;
  try { ({ wrong } = checkUse(certificate.raw)); }
  catch { throw new Error('PDF_SIGNING_CERTIFICATE contains an extension that cannot be read'); }
  if (wrong) throw new Error(`The first certificate in PDF_SIGNING_CERTIFICATE ${wrong}. Use one for signing documents. This makes a simple one: ${SELF_MADE}`);
}

function readCertificates(value: string): X509Certificate[] {
  const found = pem('PDF_SIGNING_CERTIFICATE', value).match(PEM_CERTIFICATE) ?? [];
  let certificates: X509Certificate[];
  try { certificates = found.map(text => new X509Certificate(text)); }
  catch { throw new Error('PDF_SIGNING_CERTIFICATE contains a certificate that cannot be read'); }
  if (!certificates.length) throw new Error('PDF_SIGNING_CERTIFICATE must contain a certificate');
  if (certificates.reduce((sum, { raw }) => sum + raw.length, 0) > LARGEST_CHAIN) throw new Error('PDF_SIGNING_CERTIFICATE is too large. Leave out certificates that do not belong to its chain');
  for (const [index, issuer] of certificates.slice(1).entries()) {
    const subject = certificates[index]!;
    if (!subject.checkIssued(issuer) || !subject.verify(issuer.publicKey))
      throw new Error('PDF_SIGNING_CERTIFICATE must have the signing certificate first, and after each certificate the one that issued it');
  }
  assertMaySign(certificates[0]!);
  return certificates;
}

function address(name: string, value: string, httpAllowed: (url: URL) => boolean): string {
  const url = URL.canParse(value) ? new URL(value) : undefined;
  if (!url || url.username || url.password || url.hash || !(url.protocol === 'https:' || (url.protocol === 'http:' && httpAllowed(url))))
    throw new Error(`${name} must be an https address without a user name`);
  return url.toString();
}

/** Undefined when nothing is set: finished PDFs then have no digital signature, as before version 0.7. */
export function readPdfSigning(settings: { certificate?: string; key?: string; url?: string; token?: string; timestampUrl?: string },
  isLoopback: (host: string) => boolean): PdfSigningSettings | undefined {
  const { certificate, key, url, token, timestampUrl } = settings;
  if (!certificate) {
    if (key || url || token || timestampUrl) throw new Error('PDF_SIGNING_CERTIFICATE is required when another PDF signing setting is set');
    return undefined;
  }
  if (Boolean(key) === Boolean(url)) throw new Error('Set either PDF_SIGNING_KEY or PDF_SIGNING_URL together with PDF_SIGNING_CERTIFICATE');
  if (Boolean(url) !== Boolean(token)) throw new Error('PDF_SIGNING_URL and PDF_SIGNING_TOKEN must be set together');
  const certificates = readCertificates(certificate);
  const shared = {
    certificates, algorithm: algorithmOf(certificates[0]!),
    // Timestamp servers are often only offered over http. Their answers are signed, and the question is only a hash.
    timestampUrl: timestampUrl ? address('PDF_TIMESTAMP_URL', timestampUrl, () => true) : undefined,
  };
  if (url) {
    if (!/^[\x21-\x7e]{16,4096}$/.test(token!)) throw new Error('PDF_SIGNING_TOKEN must have 16 to 4096 characters without spaces');
    return { ...shared, signer: { url: address('PDF_SIGNING_URL', url, ({ hostname }) => isLoopback(hostname)), token: token! } };
  }
  let privateKey: KeyObject;
  try { privateKey = createPrivateKey(pem('PDF_SIGNING_KEY', key!)); }
  catch { throw new Error('PDF_SIGNING_KEY must be a private key in a PEM file without a password, in base64 on one line'); }
  if (!certificates[0]!.checkPrivateKey(privateKey)) throw new Error('PDF_SIGNING_KEY does not belong to PDF_SIGNING_CERTIFICATE');
  return { ...shared, signer: { key: privateKey } };
}
