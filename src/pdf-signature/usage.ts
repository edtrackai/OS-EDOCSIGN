import { children, DerError, need, oid, readDer, type DerItem } from './der.js';

/** The guide has the same command, and a test runs it. */
export const SELF_MADE = 'openssl req -x509 -newkey rsa:3072 -sha256 -days 1825 -nodes -config examples/pdf-signer/certificate.cnf -keyout seal.key -out seal.pem';

const BASIC_CONSTRAINTS = oid('2.5.29.19'), KEY_USAGE = oid('2.5.29.15'), EXTENDED_KEY_USAGE = oid('2.5.29.37');
/** Websites, their visitors, programs, secure networks, timestamps and answers about revoked certificates. */
const OTHER_PURPOSES = [1, 2, 3, 5, 6, 7, 8, 9, 17].map(purpose => oid(`1.3.6.1.5.5.7.3.${purpose}`));
const DIGITAL_SIGNATURE = 0x80, NON_REPUDIATION = 0x40;

function readExtensions(certificate: Uint8Array): Map<string, DerItem> {
  const found = new Map<string, DerItem>();
  const list = children(need(children(readDer(certificate), 0x30)[0]), 0x30).find(({ tag }) => tag === 0xa3);
  if (!list) return found;
  for (const extension of children(need(children(list)[0]), 0x30)) {
    const parts = children(extension, 0x30), name = need(parts[0], 0x06).bytes.toString('hex');
    // Two answers to one question: programs would not agree on which one counts.
    if (found.has(name)) throw new DerError();
    found.set(name, need(parts.at(-1), 0x04));
  }
  return found;
}

/** What is wrong with a certificate for signing documents, or undefined. Programs that read the PDF check the same things. */
export function wrongUse(certificate: Uint8Array): string | undefined {
  const extensions = readExtensions(certificate);
  const read = (name: Buffer) => { const value = extensions.get(name.toString('hex')); return value && readDer(value.body); };
  const constraints = read(BASIC_CONSTRAINTS), usage = read(KEY_USAGE), purposes = read(EXTENDED_KEY_USAGE);

  const [authority] = constraints ? children(constraints, 0x30) : [];
  if (authority?.tag === 0x01) {
    if (authority.body.length !== 1) throw new DerError();
    if (authority.body[0]) return 'is the certificate of an authority (CA:TRUE), which signs certificates and not documents';
  }
  if (usage) {
    const bits = need(usage, 0x03).body;
    if (bits.length < 1 || bits[0]! > 7) throw new DerError();
    if (!((bits[1] ?? 0) & (DIGITAL_SIGNATURE | NON_REPUDIATION))) return 'may not sign: its key usage has neither digitalSignature nor nonRepudiation';
  }
  if (purposes && children(purposes, 0x30).every(purpose => OTHER_PURPOSES.some(other => other.equals(need(purpose, 0x06).bytes))))
    return 'is only for something else, for example websites, programs or timestamps (extended key usage)';
  return undefined;
}
