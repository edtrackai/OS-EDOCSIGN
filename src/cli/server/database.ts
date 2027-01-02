import pg from 'pg';
import { z } from 'zod';
import { databaseConnection, serviceDatabaseRole } from '../../config/index.js';
import { LIMITS } from '../../contract/index.js';
import { HOLD_ERASURES } from '../../store/closures.js';
import { migrate, SCHEMA_VERSION } from '../../store/index.js';
import { CommandError } from '../index.js';

/** An address from the settings, for another database on the same server. */
function address(setting: 'DATABASE_URL' | 'ADMIN_DATABASE_URL', database?: string): URL {
  let url: URL;
  try { url = new URL(databaseConnection(setting, process.env, () => {})); }
  catch (error) { throw new CommandError((error as Error).message); }
  if (database) url.pathname = '/' + database;
  return url;
}
export const serviceAddress = (database?: string) => address('DATABASE_URL', database).toString();

/** The live database is the one in the settings. A restore builds `_incoming` beside it, and keeps the old one as `_before_` and a time. */
const live = () => address('ADMIN_DATABASE_URL').pathname.slice(1);
const incoming = () => live() + '_incoming';
const isAside = (name: string) => name.startsWith(live() + '_before_') && /^_before_[0-9]{8}t[0-9]{6}z$/.test(name.slice(live().length));

export function checkName(name: string): string {
  if (name !== live() && name !== incoming() && !isAside(name)) throw new CommandError('There is no such database');
  return name;
}

async function using<T>(connectionString: string, work: (client: pg.Client) => Promise<T>): Promise<T> {
  // A restored database can have functions of its own with the names of PostgreSQL's. With this path they are never the ones that are called.
  const client = new pg.Client({ connectionString, connectionTimeoutMillis: 10_000, options: '-c search_path=pg_catalog' });
  // A connection that ends later must not end the process: the next query reports it.
  client.on('error', () => {});
  await client.connect();
  try { return await work(client); } finally { await client.end().catch(() => {}); }
}

/** The migration role sees every account, because it may bypass row security. */
export const withAdmin = <T>(work: (client: pg.Client) => Promise<T>, database?: string) => using(address('ADMIN_DATABASE_URL', database).toString(), work);

/** Only ever in the database `postgres`. The superuser must never work inside a database that came out of a backup: code in it would run with all rights. */
function withSuperuser<T>(work: (client: pg.Client) => Promise<T>) {
  const password = process.env.POSTGRES_PASSWORD;
  if (!password) throw new CommandError('POSTGRES_PASSWORD is required');
  const url = address('ADMIN_DATABASE_URL', 'postgres');
  url.username = process.env.POSTGRES_USER || 'postgres';
  url.password = encodeURIComponent(password);
  return using(url.toString(), work);
}

const exists = async (client: pg.Client, name: string) => Boolean((await client.query('SELECT 1 FROM pg_database WHERE datname=$1', [name])).rowCount);

/** Makes the two roles and the database, as often as it is called. With `empty`, an unfinished restored database is thrown away first. */
export async function prepareDatabase(name = live(), empty = false) {
  if (empty && name !== incoming()) throw new CommandError('Only an unfinished restore can be thrown away');
  const service = address('DATABASE_URL'), owner = address('ADMIN_DATABASE_URL');
  await withSuperuser(async client => {
    // PostgreSQL writes a statement that failed into its log, and these hold passwords.
    await client.query("SET log_min_error_statement='panic'; SET log_statement='none'; SET log_min_duration_statement=-1");
    for (const [url, rights] of [[service, 'NOBYPASSRLS'], [owner, 'BYPASSRLS']] as const) {
      const role = decodeURIComponent(url.username), password = decodeURIComponent(url.password);
      const command = (await client.query('SELECT 1 FROM pg_roles WHERE rolname=$1', [role])).rowCount ? 'ALTER' : 'CREATE';
      await client.query(`${command} ROLE ${client.escapeIdentifier(role)} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE ${rights} PASSWORD ${client.escapeLiteral(password)}`);
    }
    // What code in a restored database could have changed about its own role, for every database here.
    const roles = [service, owner].map(url => decodeURIComponent(url.username));
    for (const role of roles) await client.query(`ALTER ROLE ${client.escapeIdentifier(role)} RESET ALL`);
    const changed = await client.query<{ role: string; name: string }>(`SELECT r.rolname AS role,d.datname AS name FROM pg_db_role_setting s
      JOIN pg_roles r ON r.oid=s.setrole JOIN pg_database d ON d.oid=s.setdatabase WHERE r.rolname=ANY($1)`, [roles]);
    for (const row of changed.rows) await client.query(`ALTER ROLE ${client.escapeIdentifier(row.role)} IN DATABASE ${client.escapeIdentifier(row.name)} RESET ALL`);
    const database = client.escapeIdentifier(name);
    if (empty) await client.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
    // template0 has no sorting rules of an earlier system written down, which would stop this after a change of the image.
    if (!await exists(client, name)) await client.query(`CREATE DATABASE ${database} TEMPLATE template0`);
    // The role that owns the tables does not own the database, so nothing that runs as this role can delete, rename or change one.
    await client.query(`GRANT CONNECT,CREATE,TEMPORARY ON DATABASE ${database} TO ${client.escapeIdentifier(roles[1]!)}`);
  });
}

/** Text indexes were built with the sorting rules of the system in the image. With other rules they no longer find everything. */
export const describeSorting = () => withAdmin(async client => {
  const row = (await client.query<{ then: string | null; now: string | null }>(
    'SELECT datcollversion AS then,pg_database_collation_actual_version(oid) AS now FROM pg_database WHERE datname=current_database()')).rows[0]!;
  return row.then === null || row.then === row.now ? [] : [`THE SORTING RULES CHANGED under this database, from ${printable(row.then)} to ${printable(row.now ?? 'none')}. Searches can miss something. `
    + 'Make a backup, restore it on this server, and the database is built again with the new rules: see "When something does not work" in docs/operators.md.'];
});

export async function schemaVersion(client: pg.Client): Promise<number | null> {
  if (!(await client.query("SELECT to_regclass('esign.schema_version') AS present")).rows[0].present) return null;
  return (await client.query('SELECT version FROM esign.schema_version')).rows[0]?.version ?? null;
}

/** What is still open in a database that comes back must not open anything again: whoever signed out since then did so for good. Devices stay. */
const END_SIGN_INS = `UPDATE esign.office_sessions SET data=data||jsonb_build_object('endedAt',n.at) FROM (SELECT to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS at) n WHERE data->>'endedAt' IS NULL;
  UPDATE esign.sign_ins SET data=data||jsonb_build_object('endedAt',n.at) FROM (SELECT to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS at) n WHERE data->>'endedAt' IS NULL;
  UPDATE esign.sign_in_codes SET data=data||jsonb_build_object('endedAt',n.at) FROM (SELECT to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS at) n WHERE data->>'endedAt' IS NULL;
  UPDATE esign.members SET data=data||'{"setup":null}' WHERE data->'setup'<>'null'`;

/** Nobody knows what went out of these after the backup, so none goes on by itself. A start without sending does the same for a database that was restored by hand. */
const STOP_BATCHES = `UPDATE esign.batches SET data=data||jsonb_build_object('state','stopped','round',(data->>'round')::int+1,'waiting',null,'stoppedFor','restored','endedAt',n.at,'history',data->'history'||jsonb_build_object('action','stopped','at',n.at))
  FROM (SELECT to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS at) n WHERE data->>'state'='running'`;

/** For a database that was restored by hand. `migrateDatabase` does it for one that a restore put beside the live one. */
export const endSignIns = () => withAdmin(async client => { await client.query(END_SIGN_INS); });

/** Accounts that were erased, or are being erased, in the database that is in use now. None when there is no such database yet. */
async function erasedAccounts(): Promise<Record<string, unknown>[]> {
  try {
    return await withAdmin(async client => (await client.query("SELECT to_regclass('esign.closures') AS present")).rows[0].present
      ? (await client.query("SELECT * FROM esign.closures WHERE erased_at IS NOT NULL OR erase_started IS NOT NULL OR held='erased'")).rows : []);
  } catch (error) { if ((error as { code?: string }).code === '3D000') return []; throw error; }
}
/**
 * An account that was erased after the backup is back with it. It comes back shut: its links do not work and nothing of it goes out.
 * The operator decides whether it is erased again, because sometimes it is the reason for the restore.
 * When the backup is older than the account, only the row of its erase comes along, so that a later restore still knows of it.
 * Done at the last moment, when the service is off, so that no erase is missed.
 */
async function keepShut(client: pg.Client) {
  if (!(await client.query("SELECT to_regclass('esign.closures') AS present")).rows[0].present) return;
  for (const { account_id, product_id, closed_at, closed_by, requests, erase_at, erase_asked_by, erase_started, cancelled, documents, erased_at } of await erasedAccounts()) {
    await client.query(`INSERT INTO esign.closures(account_id,product_id,closed_at,closed_by,requests,settled,erase_at,erase_asked_by,erase_started,cancelled,documents,erased_at)
      SELECT $1,$2,$3,$4,$5,true,$6,$7,$8,$9,$10,coalesce($11::timestamptz,date_trunc('milliseconds',clock_timestamp())) WHERE NOT EXISTS(SELECT 1 FROM esign.accounts WHERE account_id=$1) ON CONFLICT DO NOTHING`,
      [account_id, product_id, closed_at, closed_by, requests, erase_at, erase_asked_by, erase_started, cancelled, documents, erased_at]);
    const { rowCount } = await client.query(`INSERT INTO esign.closures(account_id,product_id,closed_at,closed_by,requests,settled,held) SELECT $1,$2,$3,$4,$5,true,'erased' FROM esign.accounts WHERE account_id=$1
      ON CONFLICT(account_id) DO UPDATE SET settled=true,held='erased',erase_at=NULL WHERE closures.erased_at IS NULL`, [account_id, product_id, closed_at, closed_by, requests]);
    if (rowCount) await client.query('DELETE FROM esign.jobs WHERE account_id=$1', [account_id]);
  }
}

export const migrateDatabase = (name?: string) => withAdmin(async client => {
  const version = await schemaVersion(client);
  if (version !== null && version > SCHEMA_VERSION) throw new CommandError('This database was made by a newer version of the service');
  await migrate(client, serviceDatabaseRole(process.env.DATABASE_URL));
  // A job that was being worked on when a backup was made would wait ten minutes for a worker that is not there any more.
  if (name && name !== live()) await client.query('UPDATE esign.jobs SET lease=NULL WHERE lease IS NOT NULL; ' + END_SIGN_INS + ';' + STOP_BATCHES + ';' + HOLD_ERASURES);
}, name);

export const listDatabases = () => withSuperuser(async client => (await client.query<{ name: string; bytes: string }>(
  "SELECT datname AS name,pg_database_size(oid) AS bytes FROM pg_database WHERE datname=$1 OR datname=$2 OR starts_with(datname,$3) ORDER BY datname",
  [live(), incoming(), live() + '_before_'])).rows.filter(row => row.name === live() || row.name === incoming() || isAside(row.name)));

/** Puts `name` in the place of the live database, which gets the name `aside`. Both happen or neither. */
export async function swapDatabase(name: string, aside: string) {
  if (name !== incoming() && !isAside(name) || !isAside(aside) || name === aside) throw new CommandError('There is no such database');
  if (await withSuperuser(client => exists(client, name))) await withAdmin(keepShut, name);
  return withSuperuser(async client => {
    await client.query('BEGIN');
    try {
      if (!await exists(client, name)) throw new CommandError('There is no such database');
      await client.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=ANY($1) AND pid<>pg_backend_pid()', [[live(), name]]);
      const replaced = await exists(client, live());
      if (replaced) await client.query(`ALTER DATABASE ${client.escapeIdentifier(live())} RENAME TO ${client.escapeIdentifier(aside)}`);
      await client.query(`ALTER DATABASE ${client.escapeIdentifier(name)} RENAME TO ${client.escapeIdentifier(live())}`);
      await client.query('COMMIT');
      return replaced;
    } catch (error) { await client.query('ROLLBACK'); throw error; }
  });
}

/** With `empty`, only a database that never had anything of the service in it. */
export async function deleteDatabase(name: string, empty = false) {
  if (!isAside(name) && name !== incoming()) throw new CommandError('Only a database that a restore put aside can be deleted');
  if (empty && await withAdmin(schemaVersion, name) !== null) throw new CommandError('This database is not empty. It was not deleted.');
  await withSuperuser(client => client.query(`DROP DATABASE IF EXISTS ${client.escapeIdentifier(name)} WITH (FORCE)`));
}

const plural = (count: number, one: string, many = one + 's') => `${count} ${count === 1 ? one : many}`;

/** Reminders that are due and can still go out: none does in the last hours before the end of a request, or after it. */
const DUE_REMINDERS = `r.data->'request'->>'status'='in_progress' AND (r.data->>'remindAt')::timestamptz<=now() AND (s#>>'{reminder,nextAt}')::timestamptz<=now()
  AND (r.data->'request'->>'expiresAt')::timestamptz>=now()+interval '${LIMITS.reminderQuietHours} hours'`;

/** What is waiting to leave the service, for the person who decides whether it may. */
export async function waiting(database?: string): Promise<string[]> {
  return withAdmin(async client => {
    const counts = Object.fromEntries((await client.query<{ kind: string; count: number }>("SELECT data->>'kind' AS kind,count(*)::int AS count FROM esign.jobs WHERE NOT failed GROUP BY 1")).rows
      .map(row => [row.kind, row.count]));
    // A document is finished by a job of its own kind when signers filled something in.
    const documents = Object.entries(counts).reduce((sum, [kind, count]) => kind.startsWith('finalise_') ? sum + count : sum, 0);
    // A reminder becomes a job only in a service that may send. Counting those jobs too would count it twice.
    const reminders = (await client.query<{ count: number }>(`SELECT count(*)::int AS count FROM esign.requests r CROSS JOIN LATERAL jsonb_array_elements(r.data->'signerSecrets') s WHERE ${DUE_REMINDERS}`)).rows[0]!.count;
    const emails = (counts.invite_signer ?? 0) + (counts.notify_outcome ?? 0) + reminders, events = (counts.deliver_event ?? 0) + (counts.fan_out_event ?? 0);
    // A reminder is still left out when its time or the daily allowance runs out before it is let go.
    const lines = [`${reminders ? 'Up to ' : ''}${plural(emails, 'email')}, ${plural(events, 'webhook message')} and ${plural(documents, 'document')} to finish are waiting.`];
    const people = (await client.query<{ email: string; title: string; kind: string }>(`SELECT email,title,kind FROM (
      SELECT person->>'email' AS email,r.data->'request'->>'title' AS title,j.data->>'kind' AS kind,j.due,j.id
      FROM esign.jobs j JOIN esign.requests r ON r.account_id=j.account_id AND r.id=j.data->>'requestId'
      CROSS JOIN LATERAL jsonb_array_elements(r.data->'request'->'signers') person
      WHERE NOT j.failed AND j.data->>'kind' IN ('invite_signer','notify_outcome') AND person->>'id'=j.data->>'signerId'
      UNION ALL
      SELECT person->>'email',r.data->'request'->>'title','remind_signer',(s#>>'{reminder,nextAt}')::timestamptz,r.id
      FROM esign.requests r CROSS JOIN LATERAL jsonb_array_elements(r.data->'signerSecrets') s
      CROSS JOIN LATERAL jsonb_array_elements(r.data->'request'->'signers') person
      WHERE ${DUE_REMINDERS} AND person->>'id'=s->>'signerId'
      ) waiting ORDER BY due,id,email LIMIT 21`)).rows;
    // The restore stopped the ones from before it. Somebody can have sent another one since then.
    const batches = (await client.query<{ name: string; person: string | null; rows: number; waiting: number; running: boolean }>(`SELECT b.data->>'state'='running' AS running,v.data->>'name' AS name,coalesce(b.data->'confirmed'->>'agreedBy',b.data->'confirmed'->'person'->>'name') AS person,(b.data->>'rows')::int AS rows,
      (SELECT count(*)::int FROM esign.batch_rows r WHERE r.account_id=b.account_id AND r.batch_id=b.id AND r.state='waiting') AS waiting
      FROM esign.batches b LEFT JOIN esign.template_versions v ON v.account_id=b.account_id AND v.template_id=b.data->'template'->>'id' AND v.version=(b.data->'template'->>'version')::int
      WHERE b.data->>'state'='running' OR b.data->>'state'='stopped' AND b.data->>'stoppedFor'='restored' ORDER BY b.data->>'createdAt',b.id`)).rows;
    const closures = (await client.query<{ id: string; name: string; held: string; started: boolean }>(`SELECT a.id,a.data->>'name' AS name,c.held,c.erase_started IS NOT NULL AS started
      FROM esign.closures c JOIN esign.accounts a ON a.account_id=c.account_id WHERE c.erased_at IS NULL AND c.held IS NOT NULL ORDER BY a.data->>'name',a.id`)).rows;
    for (const { id, name, held, started } of closures) lines.push(started ? `  HALF ERASED: ${printable(name)}. The backup was made during its erase. Go on with it: osedocsign operator erase-account ${id} 0 --end-file-links`
      : held === 'erased' ? `  ERASED BEFORE: ${printable(name)} is back with this backup. It is shut and sends nothing. Erase it again: osedocsign operator erase-account ${id} 0 --end-file-links`
      : `  closed: ${printable(name)}. Its erase was planned when the backup was made and will not happen by itself. If it is still wanted: osedocsign operator erase-account ${id}`);
    for (const { email, title, kind } of people.slice(0, 20)) lines.push(`  ${{ invite_signer: 'invitation', remind_signer: 'reminder' }[kind] ?? 'result'} to ${printable(email)}: ${printable(title)}`);
    if (people.length > 20) lines.push('  and more');
    for (const { name, person, rows, waiting, running } of batches) lines.push(running ? `  ${plural(waiting, 'document')} of ${printable(name)} to many people, by ${printable(person)}: they go out by themselves, one after another` : `  stopped: ${printable(name)} to many people, by ${printable(person)}: ${waiting} of ${plural(rows, 'document')} not sent. Only this person or software can send the rest.`);
    return lines;
  }, database);
}

/** Names come from other people, so nothing in them may move the cursor of the operator's terminal. */
export const printable = (value: unknown) => String(value ?? '').replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, '?');

const text = z.string().nullable();
const DescriptionSchema = z.object({
  keys: z.array(z.object({ id: z.string(), label: text, account: text, revoked: z.boolean() })), endpoints: z.array(z.object({ id: z.string(), url: text })),
  requests: z.array(z.object({ id: z.string(), status: text })), documents: z.array(z.object({ id: z.string() })), deletions: z.array(z.object({ id: z.string(), kind: z.string() })),
  looks: z.array(z.object({ id: z.string(), account: text, look: z.string() })),
  closures: z.array(z.object({ id: z.string(), account: text, erased: z.boolean(), planned: z.boolean() })).default([]), templates: z.array(z.object({ id: z.string() })).default([]), accounts: z.array(z.object({ id: z.string(), name: text })).default([]),
  people: z.array(z.object({ id: z.string(), email: text, name: text, account: text, role: text, removed: z.boolean(), devices: z.array(z.string()) })),
});
export type Description = z.infer<typeof DescriptionSchema>;
export function parseDescription(input: string): Description {
  try { return DescriptionSchema.parse(JSON.parse(input)); } catch { throw new CommandError('The description of the other database is not complete'); }
}

/** What `compareDatabases` needs to know, so that a backup can be compared without being beside the live database. */
export const describeDatabase = (name?: string): Promise<Description> => withAdmin(async client => {
  const rows = async <T extends pg.QueryResultRow>(text: string) => (await client.query<T>(text)).rows;
  // A restore with a newer version looks at the database in use before it changes it. One from before 0.11.0 has no logos yet.
  const looks = Boolean((await client.query("SELECT to_regclass('esign.looks') AS present")).rows[0].present);
  // And one from before 0.13.0 has no people.
  const withPeople = Boolean((await client.query("SELECT to_regclass('esign.members') AS present")).rows[0].present);
  // And one from before 0.16.0 has no closed accounts.
  const closures = Boolean((await client.query("SELECT to_regclass('esign.closures') AS present")).rows[0].present), templates = Boolean((await client.query("SELECT to_regclass('esign.templates') AS present")).rows[0].present);
  return {
    closures: !closures ? [] : await rows("SELECT c.account_id AS id,a.data->>'name' AS account,(c.erased_at IS NOT NULL OR c.erase_started IS NOT NULL OR c.held IS NOT DISTINCT FROM 'erased') AS erased,(c.erase_at IS NOT NULL OR c.held IS NOT DISTINCT FROM 'planned') AS planned FROM esign.closures c LEFT JOIN esign.accounts a ON a.account_id=c.account_id ORDER BY 1"),
    accounts: await rows("SELECT id,data->>'name' AS name FROM esign.accounts ORDER BY id"),
    templates: !templates ? [] : await rows('SELECT id FROM esign.templates'),
    keys: await rows("SELECT k.id,k.data->>'label' AS label,a.data->>'name' AS account,k.data->>'revokedAt' IS NOT NULL AS revoked FROM esign.keys k JOIN esign.accounts a ON a.account_id=k.account_id AND a.id=k.account_id ORDER BY k.id"),
    endpoints: await rows("SELECT id,data->>'url' AS url FROM esign.endpoints ORDER BY id"),
    deletions: await rows('SELECT kind,id FROM esign.deletions ORDER BY id'),
    requests: await rows("SELECT id,data->'request'->>'status' AS status FROM esign.requests"),
    documents: await rows('SELECT id FROM esign.documents'),
    looks: !looks ? [] : await rows("SELECT l.account_id AS id,a.data->>'name' AS account,concat_ws(' ',l.accent_color,md5(l.logo)) AS look FROM esign.looks l LEFT JOIN esign.accounts a ON a.account_id=l.account_id AND a.id=l.account_id ORDER BY 1"),
    people: !withPeople ? [] : await rows(`SELECT m.id,m.data->>'email' AS email,m.data->>'name' AS name,a.data->>'name' AS account,m.data->>'role' AS role,m.data->>'removedAt' IS NOT NULL AS removed,
      ARRAY(SELECT p.id FROM esign.passkeys p WHERE p.account_id=m.account_id AND p.data->>'memberId'=m.id AND p.data->>'removedAt' IS NULL ORDER BY p.id) AS devices
      FROM esign.members m LEFT JOIN esign.accounts a ON a.account_id=m.account_id AND a.id=m.account_id ORDER BY m.id`),
  };
}, name);

/** What going back to a backup undoes, in words. `before` is the live database and `after` the restored one. */
export function compareDatabases(before: Description, after: Description): string[] {
  const sorted = ({ keys, endpoints, deletions, requests, documents }: Description) => ({
    keys: new Map(keys.map(row => [row.id, row])), endpoints: new Map(endpoints.map(row => [row.id, row.url])), deletions: new Map(deletions.map(row => [row.id, row.kind])),
    requests: new Map(requests.map(row => [row.id, row.status])), documents: new Set(documents.map(row => row.id)),
  });
  const current = sorted(before), restored = sorted(after);
  const lines: string[] = [];
  const list = (title: string, items: string[]) => { if (items.length) lines.push(title, ...items.map(item => '  ' + printable(item))); };
  const newer = [...current.requests].filter(([id]) => !restored.requests.has(id));
  const later = [...current.requests].filter(([id, status]) => status === 'completed' && restored.requests.has(id) && restored.requests.get(id) !== status);
  if (newer.length) lines.push(`${plural(newer.length, 'request')} made after the backup will be missing, ${newer.filter(([, status]) => status === 'completed').length} of them signed and finished.`);
  if (later.length) lines.push(`${plural(later.length, 'request')} finished after the backup will be unfinished again.`);
  list('These keys were revoked and will work again. Revoke them again with: osedocsign revoke KEY', [...restored.keys.values()].filter(key => !key.revoked && current.keys.get(key.id)?.revoked).map(key => `${key.id} ${key.account}, ${key.label}`));
  list('These keys were made after the backup and will stop working:', [...current.keys.values()].filter(key => !key.revoked && !restored.keys.has(key.id)).map(key => `${key.id} ${key.account}, ${key.label}`));
  list('These webhooks were deleted and will be back:', [...restored.endpoints].filter(([id]) => !current.endpoints.has(id)).map(([id, url]) => `${id} ${url}`));
  list('These records were erased and will be back. Erase them again with: osedocsign operator delete-request (or delete-document, delete-template)',
    [...current.deletions].filter(([id]) => restored.requests.has(id) || restored.documents.has(id) || after.templates.some(row => row.id === id)).map(([id, kind]) => `${kind} ${id}`));
  const closedNow = new Map(before.closures.map(row => [row.id, row])), closedThen = new Map(after.closures.map(row => [row.id, row])), names = new Map(after.accounts.map(row => [row.id, row.name]));
  list('These accounts were erased and will be back, shut. send-waiting says how to erase them again:', before.closures.filter(({ id, erased }) => erased && names.has(id)).map(({ id }) => `${id} ${names.get(id)}`));
  list('The erase of these accounts was planned and will not happen by itself. If it is still wanted, ask for it again with: osedocsign operator erase-account', after.closures.filter(({ id, erased, planned }) => planned && !erased && !before.closures.some(row => row.id === id && row.erased)).map(({ id, account }) => `${id} ${account}`));
  list('These accounts were closed after the backup and will be open again. Close them again with: osedocsign operator close-account', before.closures.filter(({ id, erased }) => !erased && !closedThen.has(id) && names.has(id)).map(({ id, account }) => `${id} ${account}`));
  list('These accounts were opened again after the backup and will be closed. Open them with: osedocsign operator reopen-account', after.closures.filter(({ id, erased }) => !erased && !closedNow.has(id) && before.accounts.some(row => row.id === id)).map(({ id, account }) => `${id} ${account}`));
  const looks = new Map(after.looks.map(row => [row.id, row.look]));
  list('The logo and the colour of these accounts will be as they were:', [...before.looks, ...after.looks.filter(row => !before.looks.some(({ id }) => id === row.id))]
    .filter(row => (looks.get(row.id) ?? '') !== (before.looks.find(({ id }) => id === row.id)?.look ?? '')).map(row => `${row.id} ${row.account}`));
  const now = new Map(before.people.map(person => [person.id, person])), then = new Map(after.people.map(person => [person.id, person]));
  const who = ({ email, name, account }: Description['people'][number]) => `${email}  ${name}, ${account}`;
  const back = after.people.filter(({ id, removed }) => !removed && now.get(id)?.removed);
  list('These people were removed and can sign in again. Remove them again with: osedocsign person remove EMAIL', back.map(who));
  list('These people were added after the backup and can no longer sign in:', before.people.filter(({ id, removed }) => !removed && (then.get(id)?.removed ?? true)).map(who));
  const stayed = after.people.flatMap(person => { const live = now.get(person.id); return live && !live.removed && !person.removed ? [{ person, live }] : []; });
  list('These people have the role again that they had:', stayed.filter(({ person, live }) => person.role !== live.role).map(({ person }) => `${who(person)}: ${person.role}`));
  list('These people can sign in again with a device that was taken away, for example a lost one. Take it away again with: osedocsign person new-device EMAIL',
    stayed.filter(({ person, live }) => person.devices.some(id => !live.devices.includes(id))).map(({ person }) => who(person)));
  return lines.length ? lines : ['The backup holds everything that the live database holds.'];
}
