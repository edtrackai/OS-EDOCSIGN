import { createHash, sign, verify, type KeyObject, type SignKeyObjectInput, type VerifyKeyObjectInput } from 'node:crypto';
import { setImmediate as breathe } from 'node:timers/promises';
import { promisify } from 'node:util';
import { z } from 'zod';
import { EsignError, type PdfSigner, type PdfWithPlace } from '../contract/index.js';
import { ALGORITHMS, issuerAndSerial, OID, readSignedData, signedAttributes, signedData } from './cms.js';
import { integer, octets, sequence } from './der.js';
import type { PdfSigningSettings } from './settings.js';
import { readTimestamp, timestampRequest } from './timestamp.js';

const signInBackground = promisify<string, Uint8Array, SignKeyObjectInput, Buffer>(sign);
const verifyInBackground = promisify<string, Uint8Array, VerifyKeyObjectInput, Uint8Array, boolean>(verify);

const CALL_TIMEOUT_MS = 15_000;
const SIGNER_ANSWER_BYTES = 16 * 1024, TIMESTAMP_ANSWER_BYTES = 32 * 1024, TIMESTAMP_BYTES = 16 * 1024;
const DAY = 86_400_000, CLOCK_DIFFERENCE_MS = 10 * 60_000;

/** What the log names, so that the operator knows what to repair. The codes are explained in docs/operators.md. */
const PROBLEMS = {
  EPDF_CERTIFICATE_EXPIRED: 'The signing certificate has expired',
  EPDF_CERTIFICATE_TOO_EARLY: 'The signing certificate is not valid yet',
  EPDF_SIGNER_UNREACHABLE: 'The outside signer did not answer',
  EPDF_SIGNER_REFUSED: 'The outside signer refused',
  EPDF_SIGNER_ANSWER: 'The outside signer gave an answer that cannot be used',
  EPDF_SIGNATURE_WRONG: 'The signature does not fit the signing certificate',
  EPDF_SIGNATURE_TOO_LARGE: 'The signature is larger than the place for it',
  EPDF_TIMESTAMP_UNREACHED: 'The timestamp server did not answer',
  EPDF_TIMESTAMP_REFUSED: 'The timestamp server refused',
  EPDF_TIMESTAMP_ANSWER: 'The timestamp server gave an answer that cannot be used',
} as const;
export type PdfSigningProblem = keyof typeof PROBLEMS;

/** The caller only hears that the service is unavailable. The cause is for the log. */
function problem(code: PdfSigningProblem): EsignError {
  return new EsignError('unavailable', { cause: Object.assign(new Error(PROBLEMS[code]), { code }) });
}
export function problemOf(error: unknown): PdfSigningProblem | undefined {
  const code = error instanceof EsignError && error.cause instanceof Error ? (error.cause as NodeJS.ErrnoException).code : undefined;
  return code && Object.hasOwn(PROBLEMS, code) ? code as PdfSigningProblem : undefined;
}

/** Posts to an address that the operator chose. Reads no more than `limit` bytes and follows no redirect. */
async function ask(url: string, headers: Record<string, string>, body: string | Uint8Array, limit: number, timeoutMs: number, signal: AbortSignal | undefined,
  problems: { silent: PdfSigningProblem; refused: PdfSigningProblem; unusable: PdfSigningProblem }): Promise<Buffer> {
  signal?.throwIfAborted();
  const deadline = AbortSignal.timeout(timeoutMs);
  const chunks: Uint8Array[] = [];
  let size = 0, status = 0;
  try {
    const answer = await fetch(url, { method: 'POST', headers, body, redirect: 'manual', signal: signal ? AbortSignal.any([signal, deadline]) : deadline });
    status = answer.status;
    if (status === 200 && answer.body) {
      // Leaving the loop also ends the connection.
      for await (const chunk of answer.body) {
        size += chunk.length;
        if (size > limit) break;
        chunks.push(chunk);
      }
    } else void answer.body?.cancel().catch(() => {});
  } catch {
    signal?.throwIfAborted();
    throw problem(problems.silent);
  }
  if (status !== 200) throw problem(status >= 500 ? problems.silent : problems.refused);
  if (size > limit) throw problem(problems.unusable);
  return Buffer.concat(chunks);
}

/** ECDSA signatures also come as two numbers side by side. Their length gives that away. */
function asDer(signature: Buffer, key: KeyObject): Buffer {
  const half = key.asymmetricKeyDetails?.namedCurve === 'secp384r1' ? 48 : 32;
  if (key.asymmetricKeyType !== 'ec' || signature.length !== 2 * half) return signature;
  return sequence(integer(signature.subarray(0, half)), integer(signature.subarray(half)));
}

/** Hashes everything except the place for the signature, a few milliseconds at a time. */
async function hashAround(algorithm: string, { bytes, start, end }: PdfWithPlace): Promise<Buffer> {
  const hash = createHash(algorithm), step = 4 * 1024 * 1024;
  for (const [from, to] of [[0, start], [end, bytes.length]] as const) {
    for (let at = from; at < to; at += step) {
      hash.update(bytes.subarray(at, Math.min(at + step, to)));
      await breathe();
    }
  }
  return hash.digest();
}

const AnswerSchema = z.object({ signature: z.base64().min(1).max(2048) });

/** `timeoutMs` is only shorter in tests. */
export function createPdfSigner({ certificates, algorithm, signer, timestampUrl }: PdfSigningSettings, timeoutMs = CALL_TIMEOUT_MS): PdfSigner & { trial(): Promise<void> } {
  const [certificate] = certificates as [typeof certificates[number], ...typeof certificates];
  const { publicKey } = certificate, { hash } = ALGORITHMS[algorithm];
  const chain = certificates.map(({ raw }) => raw);
  const signatureBytes = (publicKey.asymmetricKeyDetails?.modulusLength ?? 1024) / 8;
  const reservedBytes = chain.reduce((sum, raw) => sum + raw.length, 0) + signatureBytes + 1024 + (timestampUrl ? TIMESTAMP_BYTES : 0);
  // The whole chain has to be valid, or programs that read the PDF do not accept the signature.
  const validFrom = Math.max(...certificates.map(({ validFrom }) => Date.parse(validFrom)));
  const validTo = Math.min(...certificates.map(({ validTo }) => Date.parse(validTo)));

  async function askSigner(attributes: Buffer, signal?: AbortSignal): Promise<Buffer> {
    if ('key' in signer) return signInBackground(hash, attributes, { key: signer.key, dsaEncoding: 'der' });
    const digest = createHash(hash).update(attributes).digest('base64');
    const answer = await ask(signer.url, { authorization: `Bearer ${signer.token}`, 'content-type': 'application/json', accept: 'application/json' },
      JSON.stringify({ algorithm, digest }), SIGNER_ANSWER_BYTES, timeoutMs, signal,
      { silent: 'EPDF_SIGNER_UNREACHABLE', refused: 'EPDF_SIGNER_REFUSED', unusable: 'EPDF_SIGNER_ANSWER' });
    try { return asDer(Buffer.from(AnswerSchema.parse(JSON.parse(answer.toString('utf8'))).signature, 'base64'), publicKey); }
    catch { throw problem('EPDF_SIGNER_ANSWER'); }
  }

  const fits = (attributes: Buffer, signature: Buffer) =>
    verifyInBackground(hash, attributes, { key: publicKey, dsaEncoding: 'der' }, signature).catch(() => false);

  async function askTimestamp(url: string, signature: Buffer, signal?: AbortSignal): Promise<Buffer> {
    const question = timestampRequest(signature);
    const answer = await ask(url, { 'content-type': 'application/timestamp-query', accept: 'application/timestamp-reply' }, question.bytes, TIMESTAMP_ANSWER_BYTES, timeoutMs, signal,
      { silent: 'EPDF_TIMESTAMP_UNREACHED', refused: 'EPDF_TIMESTAMP_REFUSED', unusable: 'EPDF_TIMESTAMP_ANSWER' });
    const { token, time } = await readTimestamp(answer, signature, question.nonce).catch(() => { throw problem('EPDF_TIMESTAMP_ANSWER'); });
    // A wrong time would stay in the finished file for good, and one at which the certificate was not valid spoils the signature.
    if (Math.abs(time - Date.now()) > CLOCK_DIFFERENCE_MS || time < validFrom || time > validTo) throw problem('EPDF_TIMESTAMP_ANSWER');
    return token;
  }

  async function makeSignature(digest: Buffer, room: number, signal?: AbortSignal): Promise<Buffer> {
    const attributes = signedAttributes(chain[0]!, digest);
    const signature = await askSigner(attributes, signal);
    if (!await fits(attributes, signature)) throw problem('EPDF_SIGNATURE_WRONG');
    const timestamp = timestampUrl ? await askTimestamp(timestampUrl, signature, signal) : undefined;
    const made = signedData(chain, algorithm, attributes, signature, timestamp);
    if (made.length > room) throw problem('EPDF_SIGNATURE_TOO_LARGE');
    return made;
  }

  /** Reads the finished bytes again, as a stranger would. A finished file can never be replaced, so nothing is taken on trust. */
  async function assertSigned(pdf: PdfWithPlace): Promise<void> {
    const { bytes, start, end } = pdf;
    const range = /\/ByteRange \[(\d+) +(\d+) +(\d+) +(\d+) *\] \/Contents $/.exec(Buffer.from(bytes.subarray(Math.max(0, start - 100), start)).toString('latin1'));
    const inPlace = Buffer.from(bytes.subarray(start + 1, end - 1)).toString('latin1');
    const expected = [0, start, end, bytes.length - end];
    let good = false;
    if (range && expected.every((value, index) => Number(range[index + 1]) === value) && bytes[start] === 0x3c && bytes[end - 1] === 0x3e) {
      const stored = Buffer.from(inPlace, 'hex');
      // The length at the start of the signature says where the zeros after it begin.
      const signed = readSignedData(stored.subarray(0, 4 + stored.readUInt16BE(2)));
      good = signed.attribute(OID.messageDigest).bytes.equals(octets(await hashAround(hash, pdf))) &&
        signed.signer.bytes.equals(issuerAndSerial(chain[0]!)) && signed.certificates[0]!.equals(chain[0]!) && await fits(signed.attributes, signed.signature);
    }
    if (!good) throw new EsignError('internal_error');
  }

  return {
    certificate: {
      subject: certificate.subject.replaceAll('\n', ', '), issuer: certificate.issuer.replaceAll('\n', ', '),
      serialNumber: certificate.serialNumber, sha256: createHash('sha256').update(certificate.raw).digest('hex'),
    },
    reservedBytes,
    state(now) {
      const time = now.getTime();
      return time < validFrom ? { state: 'too_early' } : time > validTo ? { state: 'expired' } : { state: 'valid', daysLeft: Math.floor((validTo - time) / DAY) };
    },
    assertValid(now) {
      const { state } = this.state(now);
      if (state !== 'valid') throw problem(state === 'expired' ? 'EPDF_CERTIFICATE_EXPIRED' : 'EPDF_CERTIFICATE_TOO_EARLY');
    },
    async sign(pdf, signal) {
      const signature = await makeSignature(await hashAround(hash, pdf), (pdf.end - pdf.start - 2) / 2, signal);
      pdf.bytes.set(Buffer.from(signature.toString('hex'), 'latin1'), pdf.start + 1);
      await assertSigned(pdf);
      return pdf.bytes;
    },
    /** Signs something that is no document, to find a wrong setting before the first real one. */
    async trial() { await makeSignature(createHash(hash).update('trial').digest(), reservedBytes); },
  };
}
