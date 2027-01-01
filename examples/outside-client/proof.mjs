import { createHash, createPublicKey, verify } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const prefix = Buffer.from('302a300506032b6570032100', 'hex');

const fields = (value, names) => value !== null && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).length === names.length && names.every(name => Object.hasOwn(value, name));
const matchesText = (value, pattern) => typeof value === 'string' && pattern.test(value);
const instant = value => matchesText(value, /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?Z$/) &&
  Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value.slice(0, 10);
const keyFields = ['algorithm', 'keyId', 'publicKey', 'status'];
const hashes = ['originalSha256', 'presentedSha256', 'sealedSha256', 'certificateSha256'];

export function verifyProof(proof, keys) {
  if (!fields(proof, ['algorithm', 'keyId', 'payload', 'signature']) || proof.algorithm !== 'Ed25519' ||
      !matchesText(proof.keyId, /^[0-9a-f]{16}$/) || !matchesText(proof.payload, /^[A-Za-z0-9_-]+$/) ||
      !matchesText(proof.signature, /^[A-Za-z0-9_-]{85}[AQgw]$/)) throw new Error('Invalid proof format');
  if (!fields(keys, ['keys']) || !Array.isArray(keys.keys)) throw new Error('Invalid proof key list');
  for (const entry of keys.keys) {
    if (!fields(entry, entry?.status === 'compromised' ? [...keyFields, 'compromisedAt'] : keyFields) ||
        entry.algorithm !== 'Ed25519' || !matchesText(entry.keyId, /^[0-9a-f]{16}$/) ||
        !matchesText(entry.publicKey, /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/) ||
        !['active', 'retired', 'compromised'].includes(entry.status)) throw new Error('Invalid proof key list');
    if (entry.status === 'compromised' && !instant(entry.compromisedAt)) throw new Error('Invalid compromise time');
  }
  const matches = keys.keys.filter(key => key.keyId === proof.keyId);
  const entry = matches[0];
  if (matches.length !== 1 || entry.algorithm !== 'Ed25519' || proof.algorithm !== 'Ed25519') throw new Error('Unknown or ambiguous proof key');
  const raw = Buffer.from(entry.publicKey, 'base64url');
  if (raw.length !== 32 || raw.toString('base64url') !== entry.publicKey || sha(raw).slice(0, 16) !== proof.keyId) throw new Error('Invalid proof key');
  const key = createPublicKey({key: Buffer.concat([prefix, raw]), format: 'der', type: 'spki'});
  const payload = Buffer.from(proof.payload, 'base64url');
  if (payload.toString('base64url') !== proof.payload || !verify(null, payload, key, Buffer.from(proof.signature, 'base64url'))) throw new Error('Invalid proof signature');
  const record = JSON.parse(payload.toString('utf8'));
  if (record?.version !== 1) throw new Error('Unsupported proof version');
  if (!fields(record, ['version', 'requestId', 'accountId', ...hashes, 'completedAt']) ||
      !matchesText(record.requestId, /^req_[0-9a-z]{26}$/) || !matchesText(record.accountId, /^acc_[0-9a-z]{26}$/) ||
      !hashes.every(field => matchesText(record[field], /^[0-9a-f]{64}$/)) || !instant(record.completedAt))
    throw new Error('Invalid proof record');
  return entry.status === 'compromised' ? { record, status: 'compromised', compromisedAt: entry.compromisedAt } : { record, status: 'verified' };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , proofPath, keysPath, sealedPath, certificatePath] = process.argv;
  if (!certificatePath) throw new Error('Usage: proof.mjs proof.json keys.json signed.pdf certificate.pdf');
  const result = verifyProof(JSON.parse(await readFile(proofPath, 'utf8')), JSON.parse(await readFile(keysPath, 'utf8')));
  if (sha(await readFile(sealedPath)) !== result.record.sealedSha256 ||
      sha(await readFile(certificatePath)) !== result.record.certificateSha256) throw new Error('File hash differs from proof');
  if (result.status === 'compromised') {
    process.stdout.write('The files and signature match, but the key was reported as compromised at ' + result.compromisedAt +
      '. The time inside the proof cannot be trusted either, because someone who stole the key can choose any time. Other evidence is needed.\n');
    process.exitCode = 2;
  } else process.stdout.write('Ed25519 signature and supplied PDF hashes verified. The proof key holder signed the file fingerprints together with the completion time recorded by the service. This does not show when or whether the files were sent to anyone.\n');
}
