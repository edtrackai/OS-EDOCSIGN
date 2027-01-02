import { generateKeyPairSync, randomBytes, sign, X509Certificate, type KeyObject } from 'node:crypto';
import { ALGORITHMS, type Algorithm } from '../cms.js';
import { children, der, integer, NULL, octets, oid, readDer, sequence, setOf } from '../der.js';

/** Certificates and keys made for one test run. Nothing of this is ever stored in the repository. */
export interface Identity { certificate: X509Certificate; key: KeyObject; algorithm: Algorithm }

export function newKey(algorithm: Algorithm, bits = 2048) {
  return algorithm === 'RS256' ? generateKeyPairSync('rsa', { modulusLength: bits })
    : generateKeyPairSync('ec', { namedCurve: algorithm === 'ES256' ? 'P-256' : 'P-384' });
}

const name = (text: string) => sequence(
  setOf(sequence(oid('2.5.4.10'), der(0x0c, Buffer.from('Example Organisation')))),
  setOf(sequence(oid('2.5.4.3'), der(0x0c, Buffer.from(text)))));
const time = (date: Date) => der(0x18, Buffer.from(date.toISOString().replace(/\D/g, '').slice(0, 14) + 'Z'));
const days = (count: number) => new Date(Date.now() + count * 86_400_000);
export const extension = (id: string, value: Buffer) => sequence(oid(id), der(0x01, Buffer.from([0xff])), octets(value));
const CERTIFICATE_SIGNATURE = { RS256: sequence(oid('1.2.840.113549.1.1.11'), NULL), ES256: ALGORITHMS.ES256.signature, ES384: ALGORITHMS.ES384.signature };

export function identity(subject: string, options: { algorithm?: Algorithm; bits?: number; issuer?: Identity; from?: number; to?: number; kind?: 'signing' | 'authority' | 'timestamps'; extensions?: Buffer[] } = {}): Identity {
  const { algorithm = 'ES256', bits, issuer, from = -1, to = 365, kind = 'signing' } = options;
  const { publicKey, privateKey } = newKey(algorithm, bits), by = issuer ?? { key: privateKey, algorithm };
  const issuerName = issuer ? Buffer.from(issuer.certificate.raw) : undefined;
  const extensions = options.extensions ?? [
    extension('2.5.29.19', kind === 'authority' ? sequence(der(0x01, Buffer.from([0xff]))) : sequence()),
    // An authority signs certificates, everybody else signs contents and stands by it.
    extension('2.5.29.15', der(0x03, kind === 'authority' ? Buffer.from([1, 0x06]) : Buffer.from([6, 0xc0]))),
    ...(kind === 'timestamps' ? [extension('2.5.29.37', sequence(oid('1.3.6.1.5.5.7.3.8')))] : []),
  ];
  const content = sequence(der(0xa0, integer(2)), integer(Buffer.concat([Buffer.from([0x51]), randomBytes(11)])), CERTIFICATE_SIGNATURE[by.algorithm],
    issuerName ? subjectOf(issuerName) : name(subject), sequence(time(days(from)), time(days(to))), name(subject),
    publicKey.export({ type: 'spki', format: 'der' }), der(0xa3, sequence(...extensions)));
  const signature = sign(ALGORITHMS[by.algorithm].hash, content, by.key);
  return { certificate: new X509Certificate(sequence(content, CERTIFICATE_SIGNATURE[by.algorithm], der(0x03, Buffer.from([0]), signature))), key: privateKey, algorithm };
}

/** The sixth field of a version 3 certificate. */
function subjectOf(raw: Buffer): Buffer {
  return children(children(readDer(raw))[0]!)[5]!.bytes;
}

export const pem = (...identities: readonly Identity[]) => Buffer.from(identities.map(({ certificate }) => certificate.toString()).join('')).toString('base64');
export const keyPem = ({ key }: Identity) => Buffer.from(key.export({ type: 'pkcs8', format: 'pem' })).toString('base64');
