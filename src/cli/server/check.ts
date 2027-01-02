import { createHash, createHmac } from 'node:crypto';
import type pg from 'pg';
import { ProofPayloadSchema, ProofSchema, type StoredRequest, type StoredWebhookEndpoint } from '../../contract/index.js';
import type { Config } from '../../config/index.js';
import { createProofSigner } from '../../keys/proof.js';
import { SCHEMA_VERSION } from '../../store/index.js';
import { readWebhookSecret } from '../../webhooks/index.js';
import { proofKey } from '../verify.js';
import { schemaVersion, withAdmin } from './database.js';

const hash = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');
export interface DatabaseCheck { lines: string[]; problems: string[] }

/** Every stored file against the hash that was recorded for it. PostgreSQL does the arithmetic, so no file travels. */
const files = `SELECT d.id,'original' AS file FROM esign.documents d LEFT JOIN esign.blobs b ON b.account_id=d.account_id AND b.id=d.data->>'blobKey'
    WHERE encode(sha256(b.bytes),'hex') IS DISTINCT FROM d.data->>'sha256'
  UNION ALL SELECT d.id,'presented' FROM esign.documents d LEFT JOIN esign.blobs b ON b.account_id=d.account_id AND b.id=d.data->>'presentedBlobKey'
    WHERE encode(sha256(b.bytes),'hex') IS DISTINCT FROM d.data->>'presentedSha256'
  UNION ALL SELECT r.id,'sealed' FROM esign.requests r LEFT JOIN esign.blobs b ON b.account_id=r.account_id AND b.id=r.data->>'sealedBlobKey'
    WHERE r.data->'request'->>'status'='completed' AND encode(sha256(b.bytes),'hex') IS DISTINCT FROM r.data->'request'->'hashes'->>'sealed'
  UNION ALL SELECT r.id,'certificate' FROM esign.requests r LEFT JOIN esign.blobs b ON b.account_id=r.account_id AND b.id=r.data->>'certificateBlobKey'
    WHERE r.data->'request'->>'status'='completed' AND encode(sha256(b.bytes),'hex') IS DISTINCT FROM r.data->'request'->'hashes'->>'certificate'
  UNION ALL SELECT r.id,'drawn signature' FROM esign.requests r CROSS JOIN LATERAL jsonb_array_elements(r.data->'signerSecrets') s
    WHERE s->'signature'->>'imageBlobKey' IS NOT NULL AND NOT EXISTS(SELECT 1 FROM esign.blobs b WHERE b.account_id=r.account_id AND b.id=s->'signature'->>'imageBlobKey')
  ORDER BY 1,2`;

/** Every row without holding all of them in memory. */
async function* rows<T>(client: pg.Client, text: string): AsyncGenerator<T> {
  await client.query('DECLARE list NO SCROLL CURSOR FOR ' + text);
  for (;;) {
    const found = (await client.query('FETCH 200 FROM list')).rows as T[];
    if (!found.length) break;
    yield* found;
  }
  await client.query('CLOSE list');
}

/**
 * Whether a database is whole and belongs to these settings: every file has the hash that was recorded, every finished
 * request has a proof that this service's keys signed. Keys that do not fit to the links or webhooks are only reported, because
 * both can be made again and no document is lost: this happens after a leaked key was replaced. It changes nothing.
 */
export function checkDatabase(config: Pick<Config, 'proofSigningKey' | 'proofRetiredPublicKeys' | 'linkKey' | 'encryptionKey'>, database?: string): Promise<DatabaseCheck> {
  return withAdmin(async client => {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const version = await schemaVersion(client);
    if (version !== SCHEMA_VERSION) return { lines: [], problems: [`The database has version ${version ?? 'none'} and this service needs ${SCHEMA_VERSION}`] };
    const problems = (await client.query<{ id: string; file: string }>(files)).rows.map(row => `${row.id}: the ${row.file} file is missing or is not the one that was recorded`);
    const keys = createProofSigner(config.proofSigningKey, config.proofRetiredPublicKeys).keys();

    let finished = 0, links = 0, fitting = 0, endpoints = 0;
    for await (const { id, data } of rows<{ id: string; data: StoredRequest }>(client, 'SELECT id,data FROM esign.requests ORDER BY id')) {
      for (const secret of data.signerSecrets) {
        if (!secret.outcomeTokenHash) continue;
        links++;
        if (hash(createHmac('sha256', config.linkKey).update(`${id}.${secret.signerId}.${secret.linkGeneration}`).digest('base64url')) === secret.outcomeTokenHash) fitting++;
      }
      if (data.request.status !== 'completed') continue;
      finished++;
      if (!data.proof || hash(data.proof) !== data.request.hashes.proof) { problems.push(`${id}: the proof is missing or is not the one that was recorded`); continue; }
      try {
        const proof = ProofSchema.parse(JSON.parse(data.proof));
        if (!proofKey(proof, keys)) { problems.push(`${id}: the proof was not signed by a key of these settings`); continue; }
        const payload = ProofPayloadSchema.parse(JSON.parse(Buffer.from(proof.payload, 'base64url').toString('utf8')));
        const { original, presented, sealed, certificate } = data.request.hashes;
        if (payload.requestId !== id || payload.accountId !== data.accountId || payload.originalSha256 !== original || payload.presentedSha256 !== presented ||
          payload.sealedSha256 !== sealed || payload.certificateSha256 !== certificate) problems.push(`${id}: the proof belongs to other files`);
      } catch { problems.push(`${id}: the proof cannot be read`); }
    }
    const notes: string[] = [];
    if (links && !fitting) notes.push('LINK_KEY is not the key that these signing links were made with, so none of them works. New ones: operator reissue-links');
    for await (const { data } of rows<{ data: StoredWebhookEndpoint }>(client, 'SELECT data FROM esign.endpoints ORDER BY id')) {
      endpoints++;
      try { readWebhookSecret(config.encryptionKey, data, data.secretCiphertext); }
      catch { notes.push(`${data.id}: WEBHOOK_ENCRYPTION_KEY is not the key that this webhook was made with. Your software has to rotate its secret`); }
    }
    const count = async (table: 'documents' | 'evidence') => (await client.query(`SELECT count(*)::int AS count FROM esign.${table}`)).rows[0].count as number;
    return { problems, lines: [`Checked ${await count('documents')} documents, ${finished} finished requests with their proofs, ${await count('evidence')} evidence records, ${links} signing links and ${endpoints} webhooks.`, ...notes.slice(0, 20)] };
  }, database);
}
