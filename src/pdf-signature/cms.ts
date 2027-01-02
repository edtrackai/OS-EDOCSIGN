import { createHash } from 'node:crypto';
import { children, der, integer, need, NULL, octets, oid, readDer, sequence, setOf, type DerItem } from './der.js';

/** The kinds of keys that can sign, under the names that the outside signer gets. */
export const ALGORITHMS = {
  RS256: { hash: 'sha256', signature: sequence(oid('1.2.840.113549.1.1.1'), NULL) },
  ES256: { hash: 'sha256', signature: sequence(oid('1.2.840.10045.4.3.2')) },
  ES384: { hash: 'sha384', signature: sequence(oid('1.2.840.10045.4.3.3')) },
} as const;
export type Algorithm = keyof typeof ALGORITHMS;

export const OID = {
  data: oid('1.2.840.113549.1.7.1'), signedData: oid('1.2.840.113549.1.7.2'),
  contentType: oid('1.2.840.113549.1.9.3'), messageDigest: oid('1.2.840.113549.1.9.4'),
  signingCertificate: oid('1.2.840.113549.1.9.16.2.47'), timestamp: oid('1.2.840.113549.1.9.16.2.14'),
} as const;
const HASH = { sha256: sequence(oid('2.16.840.1.101.3.4.2.1')), sha384: sequence(oid('2.16.840.1.101.3.4.2.2')) } as const;

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest();
const attribute = (type: Buffer, value: Uint8Array) => sequence(type, setOf(value));

/** What gets signed: the hash of the PDF, together with the certificate that it is signed for. */
export function signedAttributes(certificate: Uint8Array, digest: Uint8Array): Buffer {
  return setOf(
    attribute(OID.contentType, OID.data),
    attribute(OID.messageDigest, octets(digest)),
    // SHA-256 is the default of this attribute, and DER leaves a default out.
    attribute(OID.signingCertificate, sequence(sequence(sequence(octets(sha256(certificate)))))),
  );
}

/** The issuer and serial number exactly as the certificate writes them. */
export function issuerAndSerial(certificate: Uint8Array): Buffer {
  const fields = children(need(children(readDer(certificate), 0x30)[0]), 0x30);
  const [serial, , issuer] = fields[0]?.tag === 0xa0 ? fields.slice(1) : fields;
  return sequence(need(issuer, 0x30).bytes, need(serial, 0x02).bytes);
}

/** A detached CMS signature (RFC 5652). `certificates` has the signing certificate first. */
export function signedData(certificates: readonly Uint8Array[], algorithm: Algorithm, attributes: Buffer, signature: Uint8Array, timestamp?: Uint8Array): Buffer {
  const { hash, signature: signatureAlgorithm } = ALGORITHMS[algorithm];
  // The same bytes as the signed ones, except that the outer tag says where they stand.
  const attributesInPlace = Buffer.from(attributes);
  attributesInPlace[0] = 0xa0;
  const signer = sequence(integer(1), issuerAndSerial(certificates[0]!), HASH[hash], attributesInPlace, signatureAlgorithm, octets(signature),
    ...(timestamp ? [der(0xa1, attribute(OID.timestamp, timestamp))] : []));
  return sequence(OID.signedData, der(0xa0, sequence(integer(1), setOf(HASH[hash]), sequence(OID.data), der(0xa0, ...certificates), setOf(signer))));
}

export interface ReadSignedData {
  contentType: DerItem;
  content: Buffer | undefined;
  certificates: Buffer[];
  /** Issuer and serial number, or a key identifier. */
  signer: DerItem;
  digestAlgorithm: DerItem;
  signatureAlgorithm: DerItem;
  attributes: Buffer;
  signature: Buffer;
  attribute(type: Buffer): DerItem;
}

/** Reads a CMS signature with exactly one signer. Throws when anything is not as the standard says. */
export function readSignedData(bytes: Uint8Array): ReadSignedData {
  const [type, wrapper] = children(readDer(bytes), 0x30);
  if (!need(type).bytes.equals(OID.signedData)) throw new Error('Not a signature');
  const fields = children(need(children(need(wrapper, 0xa0))[0]), 0x30);
  const [contentType, contentWrapper] = children(need(fields[2], 0x30));
  const signers = children(need(fields.at(-1), 0x31));
  if (signers.length !== 1) throw new Error('Not exactly one signer');
  const [, signer, digestAlgorithm, attributes, signatureAlgorithm, signature] = children(signers[0]!, 0x30);
  const attributesAsSigned = Buffer.from(need(attributes, 0xa0).bytes);
  attributesAsSigned[0] = 0x31;
  const list = children(readDer(attributesAsSigned)).map(item => children(item, 0x30));
  return {
    contentType: need(contentType, 0x06),
    content: contentWrapper && need(children(contentWrapper)[0], 0x04).body,
    certificates: fields.filter(item => item.tag === 0xa0).flatMap(item => children(item)).filter(item => item.tag === 0x30).map(item => item.bytes),
    signer: need(signer),
    digestAlgorithm: need(children(need(digestAlgorithm, 0x30))[0], 0x06),
    signatureAlgorithm: need(children(need(signatureAlgorithm, 0x30))[0], 0x06),
    attributes: attributesAsSigned, signature: need(signature, 0x04).body,
    attribute(wanted) {
      const found = list.filter(([name]) => name?.bytes.equals(wanted));
      const values = children(need(found.length === 1 ? found[0]![1] : undefined, 0x31));
      return need(values.length === 1 ? values[0] : undefined);
    },
  };
}
