import { createHash, createHmac, createPublicKey, hkdfSync, randomBytes, timingSafeEqual, verify, type KeyObject } from 'node:crypto';
import type { MadeCredential, UsedCredential } from '../contract/index.js';

// What the server has to check of a passkey, by the Web Authentication standard, level 2, 7.1 and 7.2. The make of the device is
// not asked for, and the counter is not used, because keys that are shared between the devices of one person leave it at zero.
const bytes = (text: string) => Buffer.from(text, 'base64url');
const sha256 = (data: string | Uint8Array) => createHash('sha256').update(data).digest();
const PRESENT = 0x01, VERIFIED = 0x04, HAS_KEY = 0x40;
export const CHALLENGE_MS = 5 * 60_000;

/** `purpose` says what the answer is for and who may give it, so that an answer never serves for something else or in another browser. */
export function createChallenges(linkKey: Uint8Array) {
  const key = Buffer.from(hkdfSync('sha256', linkKey, '', 'osedocsign passkey challenge v1', 32));
  const mac = (head: Uint8Array, purpose: string) => createHmac('sha256', key).update(head).update(purpose).digest();
  return {
    make(purpose: string, now: number): string {
      const head = Buffer.alloc(24);
      randomBytes(16).copy(head);
      head.writeBigUInt64BE(BigInt(now + CHALLENGE_MS), 16);
      return Buffer.concat([head, mac(head, purpose)]).toString('base64url');
    },
    fits(challenge: string, purpose: string, now: number): boolean {
      const given = bytes(challenge);
      if (given.length !== 56 || given.toString('base64url') !== challenge) return false;
      const head = given.subarray(0, 24);
      return timingSafeEqual(given.subarray(24), mac(head, purpose)) && Number(head.readBigUInt64BE(16)) > now;
    },
  };
}

/** The part that is the same when a key is made and when it is used. Gives the challenge, which the caller still has to check. */
function readAnswer(answer: { clientData: string; authenticatorData: string }, type: 'webauthn.create' | 'webauthn.get', origin: string): { challenge: string; data: Buffer } | null {
  let client: { type?: unknown; challenge?: unknown; origin?: unknown; crossOrigin?: unknown };
  try { client = JSON.parse(bytes(answer.clientData).toString('utf8')); } catch { return null; }
  const data = bytes(answer.authenticatorData);
  if (client === null || typeof client !== 'object' || client.type !== type || client.origin !== origin || (client.crossOrigin !== undefined && client.crossOrigin !== false) ||
      typeof client.challenge !== 'string' || data.length < 37 || !data.subarray(0, 32).equals(sha256(new URL(origin).hostname))) return null;
  // Somebody was there, and the device checked who: finger, face or PIN.
  if ((data[32]! & PRESENT) === 0 || (data[32]! & VERIFIED) === 0) return null;
  return { challenge: client.challenge, data };
}
function readKey(publicKey: string): KeyObject | null {
  try {
    const key = createPublicKey({ key: Buffer.from(publicKey, 'base64'), format: 'der', type: 'spki' }), about = key.asymmetricKeyDetails;
    const good = key.asymmetricKeyType === 'ec' ? about?.namedCurve === 'prime256v1' : key.asymmetricKeyType === 'rsa' && (about?.modulusLength ?? 0) >= 2048;
    return good ? key : null;
  } catch { return null; }
}

export function readMade(credential: MadeCredential, origin: string): { challenge: string } | null {
  const answer = readAnswer(credential, 'webauthn.create', origin);
  if (!answer || (answer.data[32]! & HAS_KEY) === 0 || answer.data.length < 55 || !readKey(credential.publicKey)) return null;
  const length = answer.data.readUInt16BE(53), id = answer.data.subarray(55, 55 + length);
  return length > 0 && id.length === length && id.toString('base64url') === credential.id ? { challenge: answer.challenge } : null;
}
export function readUsed(credential: UsedCredential, origin: string, publicKey: string): { challenge: string } | null {
  const answer = readAnswer(credential, 'webauthn.get', origin), key = readKey(publicKey);
  if (!answer || !key) return null;
  try {
    return verify('sha256', Buffer.concat([answer.data, sha256(bytes(credential.clientData))]), key, bytes(credential.signature)) ? { challenge: answer.challenge } : null;
  } catch { return null; }
}
