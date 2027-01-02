import { der, oid, sequence } from '../der.js';
import { extension } from './certificates.js';

export const bits = (unused: number, ...bytes: number[]) => der(0x03, Buffer.from([unused, ...bytes]));
export const keyUsage = (value: Buffer) => extension('2.5.29.15', value);
export const purposes = (...names: string[]) => extension('2.5.29.37', sequence(...names.map(oid)));
export const constraints = (...parts: Buffer[]) => extension('2.5.29.19', sequence(...parts));

const TRUE = der(0x01, Buffer.from([0xff])), both = keyUsage(bits(6, 0xc0));
const website = '1.3.6.1.5.5.7.3.1', client = '1.3.6.1.5.5.7.3.2', programs = '1.3.6.1.5.5.7.3.3', email = '1.3.6.1.5.5.7.3.4', timestamps = '1.3.6.1.5.5.7.3.8', revocation = '1.3.6.1.5.5.7.3.9';
const documents = '1.3.6.1.5.5.7.3.36', microsoft = '1.3.6.1.4.1.311.10.3.12', adobe = '1.2.840.113583.1.1.5', unknown = '1.3.6.1.4.1.99999.7';

/**
 * `unsure` is what the warning names, `warned` that nonRepudiation is missing. `pyhanko` is its answer with its ordinary settings,
 * checked on GitHub. It only looks for nonRepudiation: so it is stricter than we are without it, and lets certificates for
 * timestamps, revocation answers and authorities pass, which other programs refuse.
 */
export interface Kind { name: string; extensions: Buffer[]; ours: 'yes' | 'no'; unsure?: string[]; warned?: boolean; pyhanko: boolean }
export const kinds: Kind[] = [
  { name: 'self-made by the guide', extensions: [constraints(), both], ours: 'yes', pyhanko: true },
  { name: 'nothing in particular', extensions: [], ours: 'yes', warned: true, pyhanko: false },
  { name: 'digitalSignature only', extensions: [keyUsage(bits(7, 0x80))], ours: 'yes', warned: true, pyhanko: false },
  { name: 'nonRepudiation only', extensions: [keyUsage(bits(6, 0x40))], ours: 'yes', pyhanko: true },
  { name: 'documents', extensions: [both, purposes(documents)], ours: 'yes', pyhanko: true },
  { name: 'documents of Microsoft', extensions: [both, purposes(microsoft)], ours: 'yes', pyhanko: true },
  { name: 'documents of Adobe', extensions: [both, purposes(adobe)], ours: 'yes', pyhanko: true },
  { name: 'email', extensions: [both, purposes(email)], ours: 'yes', pyhanko: true },
  { name: 'email, client and documents', extensions: [keyUsage(bits(5, 0xe0)), purposes(client, email, microsoft, adobe)], ours: 'yes', pyhanko: true },
  { name: 'website and documents', extensions: [both, purposes(website, documents)], ours: 'yes', pyhanko: true },
  { name: 'any purpose', extensions: [both, purposes('2.5.29.37.0')], ours: 'yes', pyhanko: true },
  { name: 'client only', extensions: [both, purposes(client)], ours: 'yes', unsure: [client], pyhanko: true },
  { name: 'unknown purpose', extensions: [both, purposes(unknown)], ours: 'yes', unsure: [unknown], pyhanko: true },
  { name: 'unknown purpose and programs', extensions: [both, purposes(programs, unknown)], ours: 'yes', unsure: [unknown], pyhanko: true },
  { name: 'website', extensions: [keyUsage(bits(5, 0xa0)), purposes(website)], ours: 'no', pyhanko: false },
  { name: 'website and client', extensions: [keyUsage(bits(5, 0xa0)), purposes(website, client)], ours: 'no', pyhanko: false },
  { name: 'programs', extensions: [keyUsage(bits(7, 0x80)), purposes(programs)], ours: 'no', pyhanko: false },
  { name: 'timestamps', extensions: [both, purposes(timestamps)], ours: 'no', pyhanko: true },
  { name: 'revocation answers', extensions: [both, purposes(revocation)], ours: 'no', pyhanko: true },
  { name: 'key encryption', extensions: [keyUsage(bits(5, 0x20))], ours: 'no', pyhanko: false },
  { name: 'authority', extensions: [constraints(TRUE), keyUsage(bits(0, 0xc6))], ours: 'no', pyhanko: true },
  { name: 'authority without a usage', extensions: [constraints(TRUE)], ours: 'no', pyhanko: false },
];
