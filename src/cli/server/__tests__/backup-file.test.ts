import { randomBytes } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { decryptBackup, encryptBackup, readPassword } from '../backup-file.js';

// Making the key from the password is slow on purpose.
vi.setConfig({ testTimeout: 60_000 });

const password = 'a long password ü';
async function* pieces(bytes: Buffer, size = 7) { for (let at = 0; at < bytes.length; at += size) yield bytes.subarray(at, at + size); }
async function collect(input: AsyncIterable<Buffer>) { const all: Buffer[] = []; for await (const piece of input) all.push(piece); return Buffer.concat(all); }

it('gives back exactly what was encrypted, in pieces of any size, and never makes the same file twice', async () => {
  for (const length of [0, 1, 15, 16, 17, 5000]) {
    const plain = randomBytes(length);
    const file = await collect(encryptBackup(password, pieces(plain)));
    expect(await collect(decryptBackup(password, pieces(file, 11)))).toEqual(plain);
    if (length > 15) expect(file.includes(plain)).toBe(false);
    const again = await collect(encryptBackup(password, pieces(plain)));
    for (const [from, to] of [[20, 36], [36, 48]]) expect(again.subarray(from, to).equals(file.subarray(from, to))).toBe(false);
  }
});

it('fails for a wrong password, one changed byte anywhere, a missing end and another kind of file', async () => {
  const file = await collect(encryptBackup(password, pieces(Buffer.from('the backup'))));
  await expect(collect(decryptBackup('another password', pieces(file)))).rejects.toThrow('password is wrong');
  for (const at of [21, 40, 50, file.length - 1]) {
    const changed = Buffer.from(file);
    changed[at]! ^= 1;
    await expect(collect(decryptBackup(password, pieces(changed)))).rejects.toThrow('password is wrong');
  }
  for (const end of [30, 50, file.length - 1]) await expect(collect(decryptBackup(password, pieces(file.subarray(0, end))))).rejects.toThrow('password is wrong');
  await expect(collect(decryptBackup(password, pieces(randomBytes(200))))).rejects.toThrow('not an encrypted backup');
});

it('refuses more than one file can safely hold', async () => {
  await expect(collect(encryptBackup(password, pieces(randomBytes(101)), 100))).rejects.toThrow('64 GiB');
});

it('takes the password from the first line and refuses a short one', async () => {
  const { password: read, rest } = await readPassword(pieces(Buffer.from(password + '\nline\nmore')));
  expect(read).toBe(password);
  expect((await collect(rest)).toString()).toBe('line\nmore');
  await expect(readPassword(pieces(Buffer.from('short\nfile')))).rejects.toThrow('12 characters');
  await expect(readPassword(pieces(Buffer.from('no line end at all')))).rejects.toThrow('missing');
});
