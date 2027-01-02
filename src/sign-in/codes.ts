import { createHash, createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';

/** 32 letters and figures without the ones that look alike: no I, L, O and U. Ten of them are 50 bits. */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const LENGTH = 10;

export const newCode = () => Array.from(randomBytes(LENGTH), byte => ALPHABET[byte & 31]).join('');
/** As people see it. */
export const showCode = (code: string) => code.slice(0, 5) + '-' + code.slice(5);
/** What somebody typed, or null when it cannot be a code. Small letters, spaces and a missing hyphen do not matter. */
export function readCode(typed: string): string | null {
  if (typed.length > 100) return null;
  const code = typed.toUpperCase().replace(/[\s\p{Pd}]/gu, '').replaceAll('O', '0').replace(/[IL]/g, '1');
  return code.length === LENGTH && [...code].every(char => ALPHABET.includes(char)) ? code : null;
}

/**
 * Codes are kept only as an HMAC. 50 bits behind a plain hash could be tried out by whoever has a copy of the database.
 * The keys come from LINK_KEY and serve nothing else, and a code for an email never works as a setup code.
 */
export function createCodeHashes(linkKey: Uint8Array) {
  const keyed = (purpose: string) => {
    const key = Buffer.from(hkdfSync('sha256', linkKey, '', 'osedocsign ' + purpose + ' v1', 32));
    return (owner: string, code: string) => createHmac('sha256', key).update(JSON.stringify([owner, code])).digest('hex');
  };
  return { email: keyed('sign-in code'), setup: keyed('setup code') };
}
export type CodeHashes = ReturnType<typeof createCodeHashes>;

export const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
export const sameHash = (stored: string, expected: string) => stored.length === expected.length && timingSafeEqual(Buffer.from(stored), Buffer.from(expected));
