import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';
import { CommandError } from '../index.js';

/**
 * An exported backup: this line, 16 bytes of salt, 12 bytes of nonce, the encrypted backup, and the 16 bytes that prove all
 * of it. Both salt and nonce are new for each file, so a password that is used again never uses a key again.
 */
const MAGIC = Buffer.from('OSEDOCSIGN-BACKUP-1\n');
const HEADER = MAGIC.length + 16 + 12;
const TAG = 16;
/** AES-GCM with one nonce is only safe up to this size. */
export const MAX_BYTES = 2 ** 36 - 32;
const TOO_LARGE = 'This backup is larger than 64 GiB, which one encrypted file cannot hold. Use --plain and encrypt it with another program.';

const derive = (password: string, salt: Buffer) => scryptSync(password.normalize('NFC'), salt, 32, { N: 2 ** 17, r: 8, p: 1, maxmem: 256 * 2 ** 20 });

/** The password is the first line of the input, so that it is in no command line and in no environment. */
export async function readPassword(input: AsyncIterable<Buffer>): Promise<{ password: string; rest: AsyncGenerator<Buffer> }> {
  const pieces = input[Symbol.asyncIterator]();
  let start = Buffer.alloc(0), at = -1;
  while (at < 0) {
    const piece = await pieces.next();
    if (piece.done || start.length > 4096) throw new CommandError('The password is missing');
    start = Buffer.concat([start, piece.value]);
    at = start.indexOf(10);
  }
  const password = start.subarray(0, at).toString('utf8');
  if (password.length < 12) throw new CommandError('The password must have at least 12 characters');
  return { password, rest: (async function* () {
    yield start.subarray(at + 1);
    for (;;) { const piece = await pieces.next(); if (piece.done) return; yield piece.value; }
  })() };
}

export async function* encryptBackup(password: string, input: AsyncIterable<Buffer>, limit = MAX_BYTES): AsyncGenerator<Buffer> {
  const salt = randomBytes(16), nonce = randomBytes(12);
  const header = Buffer.concat([MAGIC, salt, nonce]);
  const cipher = createCipheriv('aes-256-gcm', derive(password, salt), nonce);
  cipher.setAAD(header);
  yield header;
  let size = 0;
  for await (const piece of input) {
    size += piece.length;
    if (size > limit) throw new CommandError(TOO_LARGE);
    yield cipher.update(piece);
  }
  yield cipher.final();
  yield cipher.getAuthTag();
}

/** What comes out may only be used when this ends without an error: the proof is at the end of the file. */
export async function* decryptBackup(password: string, input: AsyncIterable<Buffer>): AsyncGenerator<Buffer> {
  const wrong = () => new CommandError('The password is wrong, or the file is damaged or incomplete');
  let kept = Buffer.alloc(0);
  let cipher: ReturnType<typeof createDecipheriv> | undefined;
  for await (const piece of input) {
    kept = Buffer.concat([kept, piece]);
    if (!cipher) {
      if (kept.length < HEADER) continue;
      const header = kept.subarray(0, HEADER);
      if (!header.subarray(0, MAGIC.length).equals(MAGIC)) throw new CommandError('This is not an encrypted backup of this service');
      const nonce = header.subarray(HEADER - 12);
      cipher = createDecipheriv('aes-256-gcm', derive(password, header.subarray(MAGIC.length, MAGIC.length + 16)), nonce) as ReturnType<typeof createDecipheriv>;
      (cipher as import('node:crypto').DecipherGCM).setAAD(header);
      kept = kept.subarray(HEADER);
    }
    if (kept.length > TAG) {
      yield cipher.update(kept.subarray(0, kept.length - TAG));
      kept = kept.subarray(kept.length - TAG);
    }
  }
  if (!cipher || kept.length !== TAG) throw wrong();
  (cipher as import('node:crypto').DecipherGCM).setAuthTag(kept);
  try { yield cipher.final(); } catch { throw wrong(); }
}
