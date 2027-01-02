import { children, DerError, need, oid, readDer, type DerItem } from './der.js';

/** The guide has the same command, and a test runs it. */
export const SELF_MADE = 'openssl req -x509 -newkey rsa:3072 -sha256 -days 1825 -nodes -config examples/pdf-signer/certificate.cnf -keyout seal.key -out seal.pem';

const BASIC_CONSTRAINTS = oid('2.5.29.19'), KEY_USAGE = oid('2.5.29.15'), EXTENDED_KEY_USAGE = oid('2.5.29.37');
const WEBSITE = '1.3.6.1.5.5.7.3.1', CLIENT = '1.3.6.1.5.5.7.3.2';
/** Websites, programs, timestamps, and answers about revoked certificates. */
const NOT_FOR_DOCUMENTS = new Set([WEBSITE, '1.3.6.1.5.5.7.3.3', '1.3.6.1.5.5.7.3.8', '1.3.6.1.5.5.7.3.9']);
/** Everything, email, documents, and documents as Microsoft and Adobe name them. */
const FOR_DOCUMENTS = new Set(['2.5.29.37.0', '1.3.6.1.5.5.7.3.4', '1.3.6.1.5.5.7.3.36', '1.3.6.1.4.1.311.10.3.12', '1.2.840.113583.1.1.5']);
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

/** The numbers with dots that a purpose is known by. */
function dotted({ body }: DerItem): string {
  if (!body.length || body.length > 40 || body.at(-1)! & 0x80) throw new DerError();
  const arcs: bigint[] = [];
  let arc = 0n;
  for (const byte of body) {
    arc = arc * 128n + BigInt(byte & 0x7f);
    if (!(byte & 0x80)) { arcs.push(arc); arc = 0n; }
  }
  const first = arcs[0]! < 80n ? arcs[0]! / 40n : 2n;
  return [first, arcs[0]! - first * 40n, ...arcs.slice(1)].join('.');
}

/**
 * Whether a certificate may sign documents. `wrong` says why not. `unsure` lists its purposes when none of them is known to fit:
 * countries and sellers have their own ones, so these only lead to a warning. Without `nonRepudiation` most programs accept the
 * signature, but strict ones, such as pyHanko with its ordinary settings, do not.
 */
export function checkUse(certificate: Uint8Array): { wrong?: string; unsure: string[]; nonRepudiation: boolean } {
  const extensions = readExtensions(certificate);
  const read = (name: Buffer) => { const value = extensions.get(name.toString('hex')); return value && readDer(value.body); };
  const constraints = read(BASIC_CONSTRAINTS), usage = read(KEY_USAGE), extended = read(EXTENDED_KEY_USAGE);
  const refused = (wrong: string) => ({ wrong, unsure: [], nonRepudiation });
  let nonRepudiation = false;

  const [authority] = constraints ? children(constraints, 0x30) : [];
  if (authority?.tag === 0x01) {
    if (authority.body.length !== 1) throw new DerError();
    if (authority.body[0]) return refused('is the certificate of an authority (CA:TRUE), which signs certificates and not documents');
  }
  if (usage) {
    const bits = need(usage, 0x03).body;
    if (bits.length < 1 || bits[0]! > 7) throw new DerError();
    if (!((bits[1] ?? 0) & (DIGITAL_SIGNATURE | NON_REPUDIATION))) return refused('may not sign: its key usage has neither digitalSignature nor nonRepudiation');
    nonRepudiation = Boolean(bits[1]! & NON_REPUDIATION);
  }
  if (!extended) return { unsure: [], nonRepudiation };
  const purposes = children(extended, 0x30).map(purpose => dotted(need(purpose, 0x06)));
  if (!purposes.length) throw new DerError();
  if (purposes.some(purpose => FOR_DOCUMENTS.has(purpose))) return { unsure: [], nonRepudiation };
  // The certificate of a website often names its visitors too. On its own, that purpose can belong to a person or a company.
  const unsure = purposes.filter(purpose => !NOT_FOR_DOCUMENTS.has(purpose) && !(purpose === CLIENT && purposes.includes(WEBSITE)));
  return unsure.length ? { unsure, nonRepudiation } : refused('is only for something else: websites, programs, timestamps or answers about revoked certificates (extended key usage)');
}
