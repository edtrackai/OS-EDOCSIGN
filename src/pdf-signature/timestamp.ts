import { createHash, constants, randomBytes, verify, X509Certificate, type VerifyKeyObjectInput } from 'node:crypto';
import { promisify } from 'node:util';
import { issuerAndSerial, OID, readSignedData } from './cms.js';
import { children, der, integer, need, NULL, octets, oid, readDer, sequence } from './der.js';

const verifyInBackground = promisify<string, Uint8Array, VerifyKeyObjectInput, Uint8Array, boolean>(verify);
const TIMESTAMP_INFO = oid('1.2.840.113549.1.9.16.1.4');
const TIMESTAMPING = '1.3.6.1.5.5.7.3.8';
const SHA256 = oid('2.16.840.1.101.3.4.2.1');
const HASHES: readonly [Buffer, string][] = [[SHA256, 'sha256'], [oid('2.16.840.1.101.3.4.2.2'), 'sha384'], [oid('2.16.840.1.101.3.4.2.3'), 'sha512']];
const RSA = [1, 11, 12, 13].map(kind => oid(`1.2.840.113549.1.1.${kind}`));
const RSA_PSS = oid('1.2.840.113549.1.1.10');
const ECDSA = [2, 3, 4].map(kind => oid(`1.2.840.10045.4.3.${kind}`));

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest();
const isOneOf = (value: Buffer, list: readonly Buffer[]) => list.some(item => item.equals(value));

/** A question to a timestamp server (RFC 3161). It gets the hash of the signature and learns nothing about the document. */
export function timestampRequest(signature: Uint8Array) {
  const nonce = randomBytes(16);
  const imprint = sequence(sequence(SHA256, NULL), octets(sha256(signature)));
  return { nonce, bytes: sequence(integer(1), imprint, integer(nonce), der(0x01, Buffer.from([0xff]))) };
}

/** `20270102T…` without the T, always in UTC. Parts of a second are optional. */
function instant(text: string): number {
  const match = /^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)(?:\.\d{1,9})?Z$/.exec(text.slice(0, 32));
  const time = match ? Date.parse(`${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6]}Z`) : NaN;
  if (Number.isNaN(time)) throw new Error('Not a time');
  return time;
}

/** Gives back the timestamp from an answer, after checking that it is about this signature, that it answers this question and that its own signature is right. */
export async function readTimestamp(answer: Uint8Array, signature: Uint8Array, nonce: Uint8Array): Promise<{ token: Buffer; time: number }> {
  const [status, token] = children(readDer(answer), 0x30);
  const granted = need(children(need(status, 0x30))[0], 0x02).body;
  // 0 is granted, 1 is granted with changes. Anything else is a refusal.
  if (granted.length !== 1 || granted[0]! > 1) throw new Error('Refused');
  const signed = readSignedData(need(token, 0x30).bytes);
  const content = signed.content;
  if (!content || !signed.contentType.bytes.equals(TIMESTAMP_INFO) || !signed.attribute(OID.contentType).bytes.equals(TIMESTAMP_INFO)) throw new Error('Not a timestamp');

  const [version, , imprint, , time, ...rest] = children(readDer(content), 0x30);
  const [algorithm, hashed] = children(need(imprint, 0x30));
  if (!need(version, 0x02).body.equals(Buffer.from([1])) || !need(children(need(algorithm, 0x30))[0]).bytes.equals(SHA256) ||
    !need(hashed, 0x04).body.equals(sha256(signature))) throw new Error('About something else');
  if (!rest.some(item => item.bytes.equals(integer(nonce)))) throw new Error('Answers another question');

  const hash = HASHES.find(([name]) => name.equals(signed.digestAlgorithm.bytes))?.[1];
  if (!hash || !need(signed.attribute(OID.messageDigest), 0x04).body.equals(createHash(hash).update(content).digest())) throw new Error('Changed');
  const at = instant(need(time, 0x18).body.toString('latin1'));
  for (const bytes of signed.certificates.slice(0, 10)) {
    if (signed.signer.tag === 0x30 && !signed.signer.bytes.equals(issuerAndSerial(bytes))) continue;
    const certificate = new X509Certificate(bytes), key = certificate.publicKey;
    if (!certificate.keyUsage?.includes(TIMESTAMPING) || Date.parse(certificate.validFrom) > at || Date.parse(certificate.validTo) < at) continue;
    const scheme = signed.signatureAlgorithm.bytes, rsa = key.asymmetricKeyType === 'rsa';
    const how = rsa && isOneOf(scheme, RSA) ? { key }
      : rsa && scheme.equals(RSA_PSS) ? { key, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: constants.RSA_PSS_SALTLEN_AUTO }
      : key.asymmetricKeyType === 'ec' && isOneOf(scheme, ECDSA) ? { key, dsaEncoding: 'der' as const } : undefined;
    if (how && await verifyInBackground(hash, signed.attributes, how, signed.signature)) return { token: token!.bytes, time: at };
  }
  throw new Error('No certificate fits its signature');
}
