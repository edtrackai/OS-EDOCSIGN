import type pg from 'pg';
import { JOB_MAX_RUNTIME_SECONDS, LIMITS } from '../contract/index.js';
import type { AccountSummary, ClosureTx, StoredClosure } from '../contract/index.js';

/**
 * One row for each account that was closed. After an erase it is all that stays, so it never holds anything about a person.
 * The service can read its own and changes one only through the functions below, which check for themselves.
 * `held` is set by a restore: `planned` for an erase that has to be asked for again, and `erased` for an account that was gone already.
 */
export const closureTables = `
  CREATE TABLE IF NOT EXISTS esign.closures (account_id text PRIMARY KEY, product_id text, closed_at timestamptz NOT NULL, closed_by text NOT NULL,
    requests text NOT NULL CHECK(requests IN ('finish','cancel')), settled boolean NOT NULL DEFAULT false, erase_at timestamptz, erase_asked_by text, erase_started timestamptz,
    cancelled integer NOT NULL DEFAULT 0, documents integer, erased_at timestamptz, held text CHECK(held IN ('planned','erased')));
  -- Since when nothing is sent, as after a restore. Each start writes it down, and an instance that sends takes it back every ten seconds.
  ALTER TABLE esign.schema_version ADD COLUMN IF NOT EXISTS held_since timestamptz;
  CREATE INDEX IF NOT EXISTS customers_account_idx ON esign.customers ((data->>'customerId'));
`;
/** Nothing new can come into a closed account through these. The rest only follows from them. */
const GATED = ['customers', 'keys', 'documents', 'requests', 'endpoints', 'office_sessions', 'templates', 'template_versions', 'looks', 'members', 'sign_in_codes', 'sign_ins', 'passkeys', 'batches'];
/** In this order, because evidence belongs to a request, a row to its batch and a version to its template. Blobs, jobs and requests have steps of their own. */
const ERASED = ['evidence', 'requests', 'documents', 'batch_rows', 'batches', 'template_versions', 'templates', 'office_sessions', 'sign_in_codes', 'sign_ins', 'passkeys', 'members',
  'member_changes', 'looks', 'endpoints', 'idempotency', 'email_allowances', 'deletions', 'keys', 'jobs'];
const STEP = { blobs: 100, bytes: 50_000_000, rows: 500 };
const lock = (kind: '' | '_shared', account: string) => `PERFORM pg_advisory_xact_lock${kind}(hashtextextended('esign.account:'||${account},0))`;
const mine = "current_setting('esign.account_id',true)";
const open = "data->'request'->>'status' IN ('in_progress','completing')";
/** Until when signers were promised that they can fetch the finished files. */
const linksUntil = (account: string) => `(SELECT max((s->>'filesTokenExpiresAt')::timestamptz) FROM esign.requests r CROSS JOIN LATERAL jsonb_array_elements(r.data->'signerSecrets') s
  WHERE r.account_id=${account} AND r.data->'request'->>'status'='completed')`;

/** Its erase has begun, or it was erased before a restore. Nothing of it is found, sent or ended any more. */
export const isGone = (account: string) => `EXISTS(SELECT 1 FROM esign.closures gone WHERE gone.account_id=${account} AND (gone.erase_started IS NOT NULL OR gone.held='erased'))`;

/** An erase that was planned before a backup can have been called back after it. So nothing goes on by itself in a restored database. */
export const HOLD_ERASURES = "UPDATE esign.closures SET held=coalesce(held,'planned'),erase_at=NULL WHERE erase_at IS NOT NULL AND erased_at IS NULL";

export async function addClosures(admin: pg.ClientBase, role: string): Promise<void> {
  const functions: [name: string, args: string, returns: string, body: string][] = [
    ['close_account', 'r text, b text', 'text', `BEGIN
      -- Waits for everything that is being saved in this account, and whatever comes later finds the row.
      ${lock('', mine)};
      IF EXISTS(SELECT 1 FROM esign.customers WHERE account_id=${mine}) THEN RETURN 'product'; END IF;
      IF NOT EXISTS(SELECT 1 FROM esign.accounts WHERE account_id=${mine}) THEN RETURN 'missing'; END IF;
      INSERT INTO esign.closures(account_id,product_id,closed_at,closed_by,requests) VALUES(${mine},(SELECT account_id FROM esign.customers WHERE data->>'customerId'=${mine}),date_trunc('milliseconds',clock_timestamp()),b,r)
        ON CONFLICT(account_id) DO UPDATE SET requests='cancel',closed_by=b,settled=false WHERE closures.requests='finish' AND excluded.requests='cancel' AND closures.erase_started IS NULL AND closures.held IS DISTINCT FROM 'erased';
      RETURN 'closed';
    END`],
    // Somebody who got the wrong customer erased can fetch them from a backup, but only the operator.
    ['reopen_account', 'even_erased boolean', 'integer', `DECLARE n integer; BEGIN
      -- Waits for whatever is being cancelled or ended because of the closure. Nothing of that happens after it.
      ${lock('', mine)};
      DELETE FROM esign.closures WHERE account_id=${mine} AND erase_started IS NULL AND erased_at IS NULL AND (even_erased OR held IS DISTINCT FROM 'erased') RETURNING cancelled INTO n;
      RETURN n;
    END`],
    ['count_cancelled', '', 'void', `BEGIN UPDATE esign.closures SET cancelled=cancelled+1 WHERE account_id=${mine}; END`],
    ['plan_erase', 'n text, b text, d integer, links boolean', 'text', `DECLARE c esign.closures; at timestamptz; BEGIN
      SELECT * INTO c FROM esign.closures WHERE account_id=${mine} FOR UPDATE;
      IF NOT FOUND THEN RETURN 'open'; END IF;
      IF c.erased_at IS NOT NULL THEN RETURN 'erased'; END IF;
      IF NOT EXISTS(SELECT 1 FROM esign.accounts WHERE account_id=${mine} AND data->>'name'=n) THEN RETURN 'name'; END IF;
      IF EXISTS(SELECT 1 FROM esign.customers WHERE account_id=${mine}) THEN RETURN 'product'; END IF;
      IF c.erase_started IS NULL AND c.held IS DISTINCT FROM 'erased' AND EXISTS(SELECT 1 FROM esign.requests WHERE account_id=${mine} AND ${open}) THEN RETURN 'requests'; END IF;
      at := date_trunc('milliseconds',clock_timestamp())+make_interval(days=>CASE WHEN b='operator' THEN greatest(d,0) ELSE greatest(d,${LIMITS.eraseDaysMin}) END);
      IF NOT links THEN at := greatest(at,${linksUntil(mine)}); END IF;
      -- Asked again, it never becomes later. Otherwise a program that repeats its call each day would put it off for ever.
      UPDATE esign.closures SET erase_at=least(erase_at,at),erase_asked_by=CASE WHEN erase_at IS NULL OR at<erase_at THEN b ELSE erase_asked_by END,held=nullif(held,'planned') WHERE account_id=${mine};
      RETURN 'planned';
    END`],
    ['settle_closure', 'r text, c timestamptz', 'void', `BEGIN UPDATE esign.closures SET settled=true WHERE account_id=${mine} AND requests=r AND closed_at=c; END`],
    /**
     * One small step of one erase. There is no counter: each step takes away some of what is still there, so after a crash the next one just goes on.
     * False when there is nothing to do for now.
     */
    ['erase_step', 'a text', 'boolean', `DECLARE c esign.closures; t text; k integer; ids text[]; BEGIN
      SELECT * INTO c FROM esign.closures WHERE account_id=a AND erase_at<=clock_timestamp() AND erased_at IS NULL FOR UPDATE SKIP LOCKED;
      IF NOT FOUND THEN RETURN false; END IF;
      IF c.erase_started IS NULL THEN
        IF EXISTS(SELECT 1 FROM esign.customers WHERE account_id=a) OR c.held IS DISTINCT FROM 'erased' AND EXISTS(SELECT 1 FROM esign.requests WHERE account_id=a AND ${open}) THEN
          UPDATE esign.closures SET erase_at=NULL WHERE account_id=a; RETURN false;
        END IF;
        UPDATE esign.closures SET erase_started=clock_timestamp(),documents=(SELECT count(*) FROM esign.requests WHERE account_id=a AND data->'request'->>'sentAt' IS NOT NULL) WHERE account_id=a;
        RETURN true;
      END IF;
      -- First everything that could still send something. What is being sent at this moment ends by itself.
      DELETE FROM esign.jobs WHERE account_id=a AND NOT failed AND data->>'kind'=ANY('{${Object.keys(JOB_MAX_RUNTIME_SECONDS).join()}}') AND (lease IS NULL OR lease<=clock_timestamp());
      IF EXISTS(SELECT 1 FROM esign.jobs WHERE account_id=a AND NOT failed AND data->>'kind'=ANY('{${Object.keys(JOB_MAX_RUNTIME_SECONDS).join()}}')) THEN RETURN false; END IF;
      DELETE FROM esign.blobs WHERE account_id=a AND id IN (SELECT y.id FROM (SELECT x.id,row_number() OVER (ORDER BY x.id) AS n,sum(octet_length(x.bytes)) OVER (ORDER BY x.id) AS total
        FROM (SELECT b.id,b.bytes FROM esign.blobs b WHERE b.account_id=a ORDER BY b.id LIMIT ${STEP.blobs}) x) y WHERE y.n=1 OR y.total<=${STEP.bytes});
      IF FOUND THEN RETURN true; END IF;
      FOREACH t IN ARRAY '{${ERASED.join()}}'::text[] LOOP
        IF t='requests' THEN
          WITH gone AS (DELETE FROM esign.requests WHERE ctid=ANY(ARRAY(SELECT ctid FROM esign.requests WHERE account_id=a LIMIT ${STEP.rows})) RETURNING id) SELECT array_agg(id),count(*) INTO ids,k FROM gone;
          IF k>0 THEN DELETE FROM esign.rate_limits WHERE starts_with(id,'link-pair:') AND substring(id FROM '[^:]*$')=ANY(ids); END IF;
        ELSE
          EXECUTE format('DELETE FROM esign.%1$I WHERE ctid=ANY(ARRAY(SELECT ctid FROM esign.%1$I WHERE account_id=$1 LIMIT ${STEP.rows}))',t) USING a;
          GET DIAGNOSTICS k=ROW_COUNT;
        END IF;
        IF k>0 THEN RETURN true; END IF;
      END LOOP;
      -- The last step. The lock waits for whoever began before the account was closed. What they left is taken in the next round.
      ${lock('', 'a')};
      FOREACH t IN ARRAY '{blobs,${ERASED.join()}}'::text[] LOOP
        EXECUTE format('SELECT count(*) FROM (SELECT 1 FROM esign.%I WHERE account_id=$1 LIMIT 1) x',t) INTO k USING a;
        IF k>0 THEN RETURN true; END IF;
      END LOOP;
      DELETE FROM esign.customers WHERE data->>'customerId'=a;
      DELETE FROM esign.accounts WHERE account_id=a;
      UPDATE esign.closures SET settled=true,held=NULL,erased_at=date_trunc('milliseconds',clock_timestamp()) WHERE account_id=a;
      RETURN true;
    END`],
    ['closures_to_do', 'l integer', 'TABLE(account_id text,erase boolean)', `BEGIN RETURN QUERY SELECT c.account_id,coalesce(c.erase_at<=clock_timestamp(),false) FROM esign.closures c
      WHERE c.erased_at IS NULL AND (NOT c.settled OR c.erase_at<=clock_timestamp()) ORDER BY c.closed_at LIMIT l; END`],
    ['begin_service', 'h boolean', 'integer', `DECLARE k integer := 0; BEGIN UPDATE esign.schema_version SET held_since=CASE WHEN h THEN clock_timestamp() END WHERE (held_since IS NOT NULL)<>h; IF h THEN ${HOLD_ERASURES}; GET DIAGNOSTICS k=ROW_COUNT; END IF; RETURN k; END`],
  ];
  await admin.query(`
    ALTER TABLE esign.closures ENABLE ROW LEVEL SECURITY;
    ALTER TABLE esign.closures FORCE ROW LEVEL SECURITY;
    DROP POLICY IF EXISTS account_isolation ON esign.closures;
    CREATE POLICY account_isolation ON esign.closures USING (account_id = ${mine}) WITH CHECK (account_id = ${mine});
    REVOKE ALL ON esign.closures FROM PUBLIC, ${role};
    GRANT SELECT ON esign.closures TO ${role};
    -- Whatever the code does, and however long ago it asked whether the account is open.
    CREATE OR REPLACE FUNCTION esign.refuse_closed() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,esign AS $body$ BEGIN
      ${lock('_shared', 'NEW.account_id')};
      IF EXISTS(SELECT 1 FROM esign.closures WHERE account_id=NEW.account_id) THEN RAISE EXCEPTION 'This account is closed' USING ERRCODE='OEC01'; END IF;
      RETURN NEW;
    END $body$;
    REVOKE ALL ON FUNCTION esign.refuse_closed FROM PUBLIC;
    ${GATED.map(table => `DROP TRIGGER IF EXISTS refuse_closed ON esign.${table}; CREATE TRIGGER refuse_closed BEFORE INSERT ON esign.${table} FOR EACH ROW EXECUTE FUNCTION esign.refuse_closed();`).join('\n')}
  `);
  for (const [name, args, returns, body] of functions) await admin.query(`CREATE OR REPLACE FUNCTION esign.${name}(${args}) RETURNS ${returns} LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,esign AS $body$${body}$body$;
    REVOKE ALL ON FUNCTION esign.${name} FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION esign.${name} TO ${role};`);
}

const instant = (value: Date | null) => value && new Date(value).toISOString();
type Ask = (sql: string, args?: unknown[]) => Promise<pg.QueryResult>;
/** `patient` waits for its answer as long as `LONG` allows. Reading each request of an account takes about two seconds for 10,000 of them. */
export const LONG = { statement: "SET LOCAL statement_timeout='110s'", answer: 115_000 };
export function closureTx(q: Ask, patient: Ask, account: string): ClosureTx {
  const call = async (sql: string, args: unknown[]) => (await q(`SELECT esign.${sql} AS value`, args)).rows[0]!.value;
  const getClosure = async (): Promise<StoredClosure | null> => {
    const row = (await q('SELECT * FROM esign.closures WHERE account_id=$1', [account])).rows[0];
    return row ? { accountId: account, productId: row.product_id, closedAt: instant(row.closed_at)!, closedBy: row.closed_by, requests: row.requests, settled: row.settled, cancelled: row.cancelled, eraseAt: instant(row.erase_at),
      eraseStarted: row.erase_started !== null, documents: row.documents, erasedAt: instant(row.erased_at), held: row.held } : null;
  };
  return {
    getClosure,
    async isOpen() {
      await q("SELECT pg_advisory_xact_lock_shared(hashtextextended('esign.account:'||$1,0))", [account]);
      return await getClosure() === null;
    },
    async closeAccount(requests, by) {
      // Longer than usual, because it waits for everything that is being saved in this account.
      await q("SET LOCAL lock_timeout='9s'");
      return call('close_account($1,$2)', [requests, by]);
    },
    async reopenAccount(evenErased) {
      await q("SET LOCAL lock_timeout='9s'");
      return call('reopen_account($1)', [evenErased]);
    },
    async planErase({ name, by, days, endFileLinks }) {
      await q(LONG.statement);
      return (await patient('SELECT esign.plan_erase($1,$2,$3,$4) AS value', [name, by, days, endFileLinks])).rows[0]!.value;
    },
    async settleClosure({ requests, closedAt }) { await call('settle_closure($1,$2)', [requests, closedAt]); },
    async countCancelled() { await call('count_cancelled()', []); },
    async countNotices() { return (await q("SELECT count(*)::int AS n FROM esign.jobs WHERE data->>'kind'='notify_outcome'")).rows[0]!.n; },
    async summariseAccount() {
      await q(LONG.statement);
      const row = (await patient(`SELECT count(*) FILTER(WHERE data->'request'->>'sentAt' IS NOT NULL)::int AS documents,count(*) FILTER(WHERE data->'request'->>'status'='completed')::int AS finished,
        count(*) FILTER(WHERE ${open})::int AS open,max(data->'request'->>'sentAt') AS last,${linksUntil('$1')} AS links FROM esign.requests WHERE account_id=$1`, [account])).rows[0]!;
      return { documents: row.documents, finished: row.finished, open: row.open, lastSentAt: row.last, fileLinksUntil: instant(row.links) } satisfies AccountSummary;
    },
    async endAllAccess(now) {
      await q("UPDATE esign.office_sessions SET data=jsonb_set(data-'start','{endedAt}',to_jsonb($1::text)) WHERE data->>'endedAt' IS NULL", [now]);
      for (const table of ['sign_ins', 'sign_in_codes']) await q(`UPDATE esign.${table} SET data=data||jsonb_build_object('endedAt',$1::text) WHERE data->>'endedAt' IS NULL`, [now]);
    },
    async listUnfinished(limit) { return (await q("SELECT id FROM esign.requests WHERE data->'request'->>'status'='in_progress' ORDER BY id LIMIT $1", [limit])).rows.map(row => row.id as string); },
    async listRunning() { return (await q("SELECT id FROM esign.batches WHERE data->>'state'='running' ORDER BY id")).rows.map(row => row.id as string); },
  };
}
