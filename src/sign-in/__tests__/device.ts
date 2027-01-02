import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';

const sha256 = (data: string | Uint8Array) => createHash('sha256').update(data).digest();
/** What a case may change. Everything is signed again with the real key, so that only the one check is left that should refuse it. */
export interface Faults { type?: string; origin?: string; host?: string; flags?: number; crossOrigin?: unknown; challenge?: string; user?: string | null; id?: string; sign?: KeyObject; change?: (client: Record<string, unknown>) => unknown }

/** A device in code: makes a key for one person and answers like a phone. */
export function softDevice(origin: string, kind: 'ec' | 'rsa' | 'weak' | 'other' = 'ec') {
  const { privateKey, publicKey } = kind === 'ec' ? generateKeyPairSync('ec', { namedCurve: 'P-256' }) : kind === 'other' ? generateKeyPairSync('ec', { namedCurve: 'P-384' }) : generateKeyPairSync('rsa', { modulusLength: kind === 'rsa' ? 2048 : 1024 });
  const id = randomBytes(32);
  let handle: string | null = null;
  const client = (type: string, challenge: string, faults: Faults) => {
    const data = { type: faults.type ?? type, challenge: faults.challenge ?? challenge, origin: faults.origin ?? origin, crossOrigin: 'crossOrigin' in faults ? faults.crossOrigin : false };
    return Buffer.from(JSON.stringify(faults.change ? faults.change(data) : data));
  };
  const head = (flags: number, faults: Faults) => Buffer.concat([sha256(faults.host ?? new URL(origin).hostname), Buffer.from([faults.flags ?? flags, 0, 0, 0, 0])]);
  return {
    id: id.toString('base64url'), privateKey,
    create(options: { challenge: string; user: { id: string } }, faults: Faults = {}) {
      handle = options.user.id;
      const length = Buffer.alloc(2); length.writeUInt16BE(id.length);
      return { id: faults.id ?? id.toString('base64url'), clientData: client('webauthn.create', options.challenge, faults).toString('base64url'),
        authenticatorData: Buffer.concat([head(0x45, faults), Buffer.alloc(16), length, id, randomBytes(77)]).toString('base64url'), publicKey: publicKey.export({ format: 'der', type: 'spki' }).toString('base64') };
    },
    get(options: { challenge: string }, faults: Faults = {}) {
      const data = head(0x05, faults), clientData = client('webauthn.get', options.challenge, faults);
      return { id: faults.id ?? id.toString('base64url'), clientData: clientData.toString('base64url'), authenticatorData: data.toString('base64url'),
        signature: sign('sha256', Buffer.concat([data, sha256(clientData)]), faults.sign ?? privateKey).toString('base64url'), userHandle: faults.user === undefined ? handle : faults.user };
    },
  };
}
