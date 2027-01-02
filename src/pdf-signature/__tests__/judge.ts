import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { createPdfSigner } from '../index.js';
import type { PdfSigningSettings } from '../settings.js';
import type { Identity } from './certificates.js';

const run = promisify(execFile);

export function signerFor(chain: readonly Identity[], other: Partial<PdfSigningSettings> = {}, timeoutMs?: number) {
  return createPdfSigner({ certificates: chain.map(({ certificate }) => certificate), algorithm: chain[0]!.algorithm, signer: { key: chain[0]!.key }, timestampUrl: undefined, ...other }, timeoutMs);
}

/** Takes a signed PDF apart the way a reader does: the signature, and everything that it is about. */
export function takeApart(pdf: Uint8Array) {
  const bytes = Buffer.from(pdf), text = bytes.toString('latin1');
  const ranges = [...text.matchAll(/\/ByteRange \[0 (\d+) +(\d+) +(\d+) *\]/g)].at(-1);
  if (!ranges) throw new Error('No signature');
  const [start, end, length] = ranges.slice(1).map(Number) as [number, number, number];
  return { start, end, length, place: text.slice(start, end), signature: Buffer.from(text.slice(start + 1, end - 1), 'hex'), content: Buffer.concat([bytes.subarray(0, start), bytes.subarray(end, end + length)]) };
}

/** OpenSSL is the judge in these tests, because it shares no code with the service. */
export async function withFiles<T>(files: Record<string, Uint8Array | string>, work: (path: (name: string) => string, openssl: (...args: string[]) => Promise<{ stdout: string; stderr: string }>) => Promise<T>): Promise<T> {
  const folder = await mkdtemp(join(tmpdir(), 'pdf-signature-')), path = (name: string) => join(folder, name);
  try {
    await Promise.all(Object.entries(files).map(([name, bytes]) => writeFile(path(name), bytes)));
    return await work(path, (...args) => run('openssl', args, { windowsHide: true }));
  } finally { await rm(folder, { recursive: true, force: true }); }
}

export async function opensslAccepts(pdf: Uint8Array, root: Identity): Promise<boolean> {
  const { signature, content } = takeApart(pdf);
  // OpenSSL wants nothing after the signature, and a reader ignores the zeros.
  const exact = signature.subarray(0, 4 + signature.readUInt16BE(2));
  return withFiles({ signature: exact, content, root: root.certificate.toString() }, (path, openssl) =>
    openssl('cms', '-verify', '-binary', '-cades', '-purpose', 'any', '-inform', 'DER', '-in', path('signature'), '-content', path('content'), '-CAfile', path('root'), '-out', path('out'))
      .then(() => true, () => false));
}
