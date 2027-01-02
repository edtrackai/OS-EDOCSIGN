import { createHash } from 'node:crypto';
import type pg from 'pg';
import { EsignError } from '../contract/index.js';
import type { BatchRowState, BatchRowView, OfficeBatchRow, BatchStanding, BatchTx, StoredBatch, StoredBatchRow } from '../contract/index.js';

export const BATCH_TABLES = ['batches', 'batch_rows'] as const;

/** Made again without harm, like those for people. Row security and rights come with those of the other tables. */
export const batchTables = `
  CREATE TABLE IF NOT EXISTS esign.batches (LIKE esign.accounts INCLUDING ALL);
  CREATE TABLE IF NOT EXISTS esign.batch_rows (account_id text, batch_id text, row integer, state text NOT NULL DEFAULT 'waiting' CHECK(state IN ('waiting','sent','failed')),
    request_id text, reason text, changed_at timestamptz NOT NULL, fingerprint text, data jsonb,
    PRIMARY KEY(account_id,batch_id,row), FOREIGN KEY(account_id,batch_id) REFERENCES esign.batches(account_id,id) ON DELETE CASCADE);
`;
export const batchIndexes = `
  -- One request for each row, whatever the code does.
  CREATE UNIQUE INDEX IF NOT EXISTS requests_batch_idx ON esign.requests (account_id,(data->'batch'->>'id'),((data->'batch'->>'row')::integer)) WHERE data->'batch' IS NOT NULL;
  CREATE INDEX IF NOT EXISTS batches_running_idx ON esign.batches (account_id,id) WHERE data->>'state'='running';
  CREATE INDEX IF NOT EXISTS batch_rows_waiting_idx ON esign.batch_rows (account_id,batch_id,row) WHERE state='waiting';
  CREATE INDEX IF NOT EXISTS batch_rows_request_idx ON esign.batch_rows (account_id,request_id) WHERE request_id IS NOT NULL;
  CREATE INDEX IF NOT EXISTS batch_rows_fingerprint_idx ON esign.batch_rows (account_id,fingerprint) WHERE fingerprint IS NOT NULL;
`;
export const batchRights = (role: string) => `GRANT UPDATE ON esign.batches, esign.batch_rows TO ${role};`;

export const batchFunctions = [
  // A product's key lives in the product's own account, so the service could not see it from here. Only for a batch of the current account.
  ['batch_standing', 'b text', 'jsonb', `SELECT jsonb_build_object(
      'key',(SELECT CASE WHEN k.data ?& ARRAY['revokedAt','expiresAt'] THEN jsonb_build_object('revokedAt',k.data->'revokedAt','expiresAt',k.data->'expiresAt') END FROM esign.keys k
        WHERE k.account_id=coalesce(x.data->'confirmed'->>'keyAccountId',x.account_id) AND k.id=x.data->'confirmed'->>'apiKeyId'),
      'member',(SELECT CASE WHEN m.data ? 'removedAt' THEN jsonb_build_object('removedAt',m.data->'removedAt') END FROM esign.members m
        WHERE m.account_id=x.account_id AND m.id=x.data->'confirmed'->'person'->>'id'))
    FROM esign.batches x WHERE x.account_id=current_setting('esign.account_id',true) AND x.id=b`],
  ['idle_batches', 'l integer', 'TABLE(account_id text,batch_id text)', `SELECT x.account_id,x.id FROM esign.batches x WHERE x.data->>'state'='running'
    AND NOT EXISTS(SELECT 1 FROM esign.jobs j WHERE NOT j.failed AND j.data->>'kind'='send_batch_row' AND j.account_id=x.account_id AND j.data->>'batchId'=x.id) ORDER BY x.account_id,x.id LIMIT l`],
  ['running_batches', 'l integer', 'TABLE(account_id text,batch_id text)', `SELECT x.account_id,x.id FROM esign.batches x WHERE x.data->>'state'='running' ORDER BY x.account_id,x.id LIMIT l`],
] as const;
/**
 * Part of the daily clean-up. What nobody confirmed goes after a day, with its rows. After 30 days no row keeps names, addresses and texts or
 * the fingerprint of them: a sent one counted from its sending, and every other one from the end of its batch.
 */
export const batchCleanUp = `; DELETE FROM esign.batches WHERE data->>'state'='checked' AND (data->>'createdAt')::timestamptz < n - interval '1 day';
  UPDATE esign.batch_rows r SET fingerprint=NULL,data=NULL FROM esign.batches x WHERE x.account_id=r.account_id AND x.id=r.batch_id AND (r.fingerprint IS NOT NULL OR r.data IS NOT NULL)
    AND CASE WHEN r.state='sent' THEN r.changed_at WHEN x.data->>'state' IN ('stopped','finished') THEN greatest(r.changed_at,(x.data->>'endedAt')::timestamptz) END < n - interval '30 days'`;

/** With the administrative role. The documents that were sent stay, and each can be deleted by itself. */
export async function deleteBatch(admin: pg.Client | pg.PoolClient, accountId: string, id: string): Promise<void> {
  const batch = (await admin.query('SELECT data FROM esign.batches WHERE account_id=$1 AND id=$2 FOR UPDATE', [accountId, id])).rows[0]?.data as StoredBatch | undefined;
  if (!batch) throw new EsignError('not_found');
  if (batch.state === 'running') throw new EsignError('invalid_state', { issues: [{ path: 'batch', message: 'This batch is still sending. Stop it first.' }] });
  await admin.query("DELETE FROM esign.jobs WHERE account_id=$1 AND data->>'batchId'=$2", [accountId, id]);
  await admin.query('DELETE FROM esign.batches WHERE account_id=$1 AND id=$2', [accountId, id]);
}
/** When its request is deleted, a row must not tell any more who got which texts. Its number stays, so that it is never sent again. */
export const forgetBatchRow = (admin: pg.Client | pg.PoolClient, accountId: string, requestId: string) =>
  admin.query('UPDATE esign.batch_rows SET fingerprint=NULL,data=NULL WHERE account_id=$1 AND request_id=$2', [accountId, requestId]);

/** A sent row whose request still waits, while no mail server ever took somebody's email and nobody tries any more. */
const undelivered = `x.data->'request'->>'status'='in_progress'
          AND EXISTS(SELECT 1 FROM jsonb_array_elements(x.data->'signerSecrets') s WHERE s->>'tokenHash' IS NOT NULL AND (s->>'sentGeneration')::integer<(s->>'linkGeneration')::integer)
        AND NOT EXISTS(SELECT 1 FROM esign.jobs j WHERE NOT j.failed AND j.data->>'kind'='invite_signer' AND j.data->>'requestId'=x.id)`;

/** Then nobody got this document. */
const reachedNobody = `${undelivered} AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(x.data->'signerSecrets') s WHERE (s->>'sentGeneration')::integer>0)`;

export function batchTx(q: (sql: string, args?: unknown[]) => Promise<pg.QueryResult>, account: string): BatchTx {
  const own = (batch: StoredBatch) => { if (batch.accountId !== account) throw new Error('Account mismatch'); };
  const get = async (id: string, lock = '') => ((await q(`SELECT data FROM esign.batches WHERE id=$1 ${lock}`, [id])).rows[0]?.data ?? null) as StoredBatch | null;
  return {
    async insertBatch(batch, rows) {
      own(batch);
      await q('INSERT INTO esign.batches(account_id,id,data) VALUES($1,$2,$3)', [account, batch.id, batch]);
      await q(`INSERT INTO esign.batch_rows(account_id,batch_id,row,changed_at,data,fingerprint)
        SELECT $1,$2,n,$3,content::jsonb,fingerprint FROM unnest($4::text[],$5::text[]) WITH ORDINALITY AS given(content,fingerprint,n)`,
      [account, batch.id, batch.createdAt, rows.map(row => JSON.stringify(row.content)), rows.map(row => row.fingerprint)]);
    },
    async assertBatchStart(maximum) {
      // One at a time for each account, so that the limit counts everything.
      await q("SELECT pg_advisory_xact_lock(hashtextextended('esign.batch:' || $1,0))", [account]);
      if ((await q("SELECT count(*)::integer AS count FROM esign.batches WHERE data->>'state'='running'")).rows[0].count >= maximum) throw new EsignError('batch_limit');
    },
    getBatch: id => get(id),
    async lockBatch(id) {
      await q("SET LOCAL lock_timeout='9s'");
      const batch = await get(id, 'FOR UPDATE');
      await q("SET LOCAL lock_timeout='3s'");
      return batch;
    },
    async updateBatch(batch) {
      own(batch);
      if (!(await q('UPDATE esign.batches SET data=$2 WHERE id=$1', [batch.id, batch])).rowCount) throw new Error('Record not found');
    },
    async batchStanding(id) { return ((await q('SELECT esign.batch_standing($1) AS standing', [id])).rows[0]?.standing ?? null) as BatchStanding | null; },
    async batchHasWork(id) { return !!(await q("SELECT 1 FROM esign.jobs WHERE NOT failed AND data->>'kind'='send_batch_row' AND data->>'batchId'=$1 LIMIT 1", [id])).rowCount; },
    async getBatchRow(batchId, row) {
      return ((await q('SELECT row,state,request_id AS "requestId",reason,data AS content FROM esign.batch_rows WHERE batch_id=$1 AND row=$2', [batchId, row])).rows[0] ?? null) as StoredBatchRow | null;
    },
    async nextBatchRow(batchId) { return (await q("SELECT row FROM esign.batch_rows WHERE batch_id=$1 AND state='waiting' ORDER BY row LIMIT 1", [batchId])).rows[0]?.row ?? null; },
    async endBatchRow(batchId, row, end, now) {
      const sent = end.state === 'sent';
      const { rowCount } = await q(`UPDATE esign.batch_rows SET state=$3,request_id=coalesce($4,request_id),reason=$5,changed_at=$6,data=CASE WHEN $3='sent' THEN NULL ELSE data END
        WHERE batch_id=$1 AND row=$2 AND state='waiting'`, [batchId, row, end.state, sent ? end.requestId : null, sent ? null : end.reason, now]);
      if (!rowCount) throw new Error('Record not found');
    },
    async listBatchRows(batchId, { status, after, limit }) {
      return (await q(`SELECT r.row,r.state AS status,r.request_id AS "requestId",x.data->'request'->>'status' AS "requestStatus",r.reason FROM esign.batch_rows r
        LEFT JOIN esign.requests x ON x.account_id=r.account_id AND x.id=r.request_id WHERE r.batch_id=$1 AND r.row>$2 AND ($3::text IS NULL OR r.state=$3) ORDER BY r.row LIMIT $4`, [batchId, after, status ?? null, limit])).rows as BatchRowView[];
    },
    async listBatches({ personId, cursor, limit }) {
      const found = (await q(`SELECT x.data,(SELECT jsonb_object_agg(c.state,c.n) FROM (SELECT r.state,count(*)::integer AS n FROM esign.batch_rows r WHERE r.account_id=x.account_id AND r.batch_id=x.id GROUP BY r.state) c) AS counts
        FROM esign.batches x WHERE x.data->>'state'<>'checked' AND ($1::text IS NULL OR x.data->'preparedBy'->'person'->>'id'=$1)
          AND ($2::text IS NULL OR (x.data->>'createdAt',x.id)<(SELECT y.data->>'createdAt',y.id FROM esign.batches y WHERE y.id=$2)) ORDER BY x.data->>'createdAt' DESC,x.id DESC LIMIT $3`, [personId ?? null, cursor ?? null, limit])).rows;
      return found.map(({ data, counts }) => ({ batch: data as StoredBatch, counts: { waiting: 0, sent: 0, failed: 0, ...counts } }));
    },
    async listOfficeBatchRows(batchId) {
      return (await q(`SELECT NULL AS "sentBefore",r.row,r.state AS status,r.request_id AS "requestId",x.data->'request'->>'status' AS "requestStatus",r.reason,
          coalesce((SELECT jsonb_agg(s->'name') FROM jsonb_array_elements(x.data->'request'->'signers') s),(SELECT jsonb_agg(p->'name') FROM jsonb_array_elements(r.data->'people') p),'[]') AS names,
          (SELECT count(*)::integer FROM jsonb_array_elements(x.data->'request'->'signers') s WHERE s->>'status'='signed') AS signed,
          (r.state='sent' AND coalesce(${undelivered},false)) AS undelivered,CASE WHEN r.state='failed' THEN r.data END AS content
        FROM esign.batch_rows r LEFT JOIN esign.requests x ON x.account_id=r.account_id AND x.id=r.request_id WHERE r.batch_id=$1 ORDER BY r.row`, [batchId])).rows as OfficeBatchRow[];
    },
    async countBatchRows(batchId) {
      const counts: Record<BatchRowState, number> = { waiting: 0, sent: 0, failed: 0 };
      for (const { state, count } of (await q('SELECT state,count(*)::integer AS count FROM esign.batch_rows WHERE batch_id=$1 GROUP BY state', [batchId])).rows) counts[state as BatchRowState] = count;
      return counts;
    },
    async retryBatchRows(batchId, now, leftOut = []) {
      // One that is left out says why. When its document exists and only the email did not arrive, it is as it was.
      await q("UPDATE esign.batch_rows SET state='failed',reason='sent_before',changed_at=$2 WHERE batch_id=$1 AND row=ANY($3::integer[]) AND request_id IS NULL", [batchId, now, leftOut]);
      await q("UPDATE esign.batch_rows SET state='sent',reason=NULL WHERE batch_id=$1 AND row=ANY($2::integer[]) AND request_id IS NOT NULL", [batchId, leftOut]);
      // While its email is still being tried, nobody has to do anything.
      return (await q(`UPDATE esign.batch_rows r SET state='waiting',reason=NULL,changed_at=$2 WHERE batch_id=$1 AND row<>ALL($3::integer[]) AND (
        state='failed' AND (data IS NOT NULL OR request_id IS NOT NULL)
        OR state='sent' AND EXISTS(SELECT 1 FROM esign.requests x WHERE x.id=r.request_id AND ${undelivered}))`, [batchId, now, leftOut])).rowCount ?? 0;
    },
    async emailsUsed(day, addresses) {
      const names = new Map(addresses.map(address => [createHash('sha256').update(address.toLowerCase()).digest('hex'), address.toLowerCase()]));
      const hits = new Map((await q('SELECT recipient,hits FROM esign.email_allowances WHERE day=$1 AND recipient=ANY($2::text[])', [day, ['', 'batches', 'reminders', ...names.keys()]])).rows.map(row => [row.recipient as string, row.hits as number]));
      return { account: hits.get('') ?? 0, batches: hits.get('batches') ?? 0, reminders: hits.get('reminders') ?? 0, addresses: new Map([...names].map(([name, address]) => [address, hits.get(name) ?? 0])) };
    },
    async listFingerprints(batchId) { return (await q(`SELECT row,fingerprint FROM esign.batch_rows r WHERE batch_id=$1 AND fingerprint IS NOT NULL
      AND (state<>'sent' OR EXISTS(SELECT 1 FROM esign.requests x WHERE x.id=r.request_id AND ${undelivered})) ORDER BY row`, [batchId])).rows as { row: number; fingerprint: string }[]; },
    async findSentRows(fingerprints, since, personId, exceptBatchId) {
      return (await q(`SELECT r.fingerprint,max(r.changed_at) AS at FROM esign.batch_rows r JOIN esign.batches x ON x.account_id=r.account_id AND x.id=r.batch_id
        WHERE r.fingerprint=ANY($1::text[]) AND (r.state='sent' AND r.changed_at>=$2 AND NOT EXISTS(SELECT 1 FROM esign.requests x WHERE x.account_id=r.account_id AND x.id=r.request_id AND ${reachedNobody}) OR r.state='waiting' AND x.data->>'state'='running') AND ($3::text IS NULL OR x.data->'preparedBy'->'person'->>'id'=$3) AND x.id IS DISTINCT FROM $4 GROUP BY r.fingerprint`, [fingerprints, since, personId ?? null, exceptBatchId ?? null]))
        .rows.map(({ fingerprint, at }) => ({ fingerprint, at: new Date(at).toISOString() }));
    },
  };
}
