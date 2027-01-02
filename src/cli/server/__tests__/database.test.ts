import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { databaseUrl } from '../../../store/__tests__/database.js';
import { createPostgresStore, SCHEMA_VERSION } from '../../../store/index.js';
import { compareDatabases, deleteDatabase, endSignIns, describeDatabase, describeSorting, listDatabases, migrateDatabase, parseDescription, prepareDatabase, schemaVersion, serviceAddress, swapDatabase, waiting, withAdmin } from '../database.js';

const live = 'server_' + randomBytes(6).toString('hex'), incoming = live + '_incoming', aside = live + '_before_20270102t101500z';
const service = live + '_service', owner = live + '_owner';
let superuser: pg.Client;
const environment = { ...process.env };

describe.skipIf(!databaseUrl)('the databases of a server', () => {
beforeAll(async () => {
  const url = new URL(databaseUrl!);
  process.env.POSTGRES_USER = decodeURIComponent(url.username);
  process.env.POSTGRES_PASSWORD = decodeURIComponent(url.password);
  process.env.DATABASE_ALLOW_INSECURE = 'true';
  const address = (role: string) => `postgres://${role}:${randomBytes(12).toString('hex')}@${url.host}/${live}`;
  process.env.DATABASE_URL = address(service);
  process.env.ADMIN_DATABASE_URL = address(owner);
  superuser = new pg.Client({ connectionString: databaseUrl });
  await superuser.connect();
});
afterAll(async () => {
  for (const name of [live, incoming, aside]) await superuser.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  await superuser.query(`DROP ROLE IF EXISTS ${service}, ${owner}`);
  await superuser.end();
  process.env = environment;
});
const names = async () => (await listDatabases()).map(row => row.name);
const mark = (name: string, text: string) => withAdmin(client => client.query(`INSERT INTO esign.accounts VALUES('acc_${text}','acc_${text}','{"name":"${text}"}')`), name);
const marks = async (name?: string) => (await withAdmin(client => client.query('SELECT id FROM esign.accounts ORDER BY id'), name)).rows.map(row => row.id);

it('makes the roles and the database as often as it is asked, with the passwords of the settings', async () => {
  await prepareDatabase();
  await migrateDatabase();
  await (await createPostgresStore(serviceAddress())).close();
  // Another password in the settings, as after a restore, is the one that works from now on.
  const url = new URL(process.env.DATABASE_URL!);
  url.password = 'another';
  process.env.DATABASE_URL = url.toString();
  await prepareDatabase();
  await migrateDatabase();
  await (await createPostgresStore(serviceAddress())).close();
  expect(await withAdmin(schemaVersion)).toBe(SCHEMA_VERSION);
  expect((await superuser.query('SELECT rolname,rolsuper,rolbypassrls,rolcreatedb,rolcreaterole FROM pg_roles WHERE rolname=ANY($1) ORDER BY rolname', [[service, owner]])).rows).toEqual([
    { rolname: owner, rolsuper: false, rolbypassrls: true, rolcreatedb: false, rolcreaterole: false },
    { rolname: service, rolsuper: false, rolbypassrls: false, rolcreatedb: false, rolcreaterole: false }]);
  await expect(prepareDatabase(live, true)).rejects.toThrow('Only an unfinished restore');
  await mark(live, 'old');
  expect(await marks()).toEqual(['acc_old']);
});

it('turns the log of PostgreSQL off before it sends a password', async () => {
  const sent = vi.spyOn(pg.Client.prototype, 'query');
  await prepareDatabase();
  const texts = sent.mock.calls.map(([text]) => String(text));
  sent.mockRestore();
  expect(texts[0]).toContain("log_min_error_statement='panic'; SET log_statement='none'; SET log_min_duration_statement=-1");
  expect(texts.filter(text => text.includes(' PASSWORD '))).toHaveLength(2);
});

it('refuses a database of a newer version', async () => {
  await withAdmin(client => client.query('UPDATE esign.schema_version SET version=version+1'));
  await expect(migrateDatabase()).rejects.toThrow('newer version');
  await withAdmin(client => client.query('UPDATE esign.schema_version SET version=version-1'));
});

it('puts a restored database in the place of the live one, both names or neither, and back', async () => {
  await prepareDatabase(incoming, true);
  await migrateDatabase(incoming);
  await mark(incoming, 'unfinished');
  // An earlier attempt that was cut off leaves nothing behind.
  await prepareDatabase(incoming, true);
  await migrateDatabase(incoming);
  await mark(incoming, 'new');

  // The name for the old database is taken.
  await superuser.query(`CREATE DATABASE ${aside}`);
  await expect(swapDatabase(incoming, aside)).rejects.toThrow();
  expect(await marks()).toEqual(['acc_old']);
  await superuser.query(`DROP DATABASE ${aside}`);

  // Somebody is still connected to the live database.
  const visitor = new pg.Client({ connectionString: process.env.ADMIN_DATABASE_URL });
  visitor.on('error', () => {});
  await visitor.connect();
  expect(await swapDatabase(incoming, aside)).toBe(true);
  expect(await marks()).toEqual(['acc_new']);
  expect(await marks(aside)).toEqual(['acc_old']);
  expect(await names()).toEqual([live, aside]);

  // Only a database without anything of the service in it counts as empty.
  await expect(deleteDatabase(aside, true)).rejects.toThrow('not empty');
  await superuser.query(`CREATE DATABASE ${live}_before_20270102t111600z`);
  await deleteDatabase(live + '_before_20270102t111600z', true);
  expect(await names()).toEqual([live, aside]);
  const second = live + '_before_20270102t111500z';
  await swapDatabase(aside, second);
  expect(await marks()).toEqual(['acc_old']);
  await deleteDatabase(second);
  expect(await names()).toEqual([live]);
  for (const name of [live, 'postgres', live + '_before_x; DROP']) await expect(deleteDatabase(name)).rejects.toThrow('put aside');
  await expect(swapDatabase('postgres', aside)).rejects.toThrow('no such database');
  await expect(swapDatabase(incoming, aside)).rejects.toThrow('no such database');
  expect(await marks()).toEqual(['acc_old']);
});

it('goes on at once with the work that was under way when a backup was made, and leaves the live work alone', async () => {
  await prepareDatabase(incoming, true);
  await migrateDatabase(incoming);
  const leased = async (name: string) => (await withAdmin(client => client.query("SELECT lease IS NOT NULL AS leased FROM esign.jobs WHERE id='job_leased'"), name)).rows;
  for (const name of [live, incoming]) {
    await withAdmin(client => client.query("INSERT INTO esign.jobs(account_id,id,data,due,lease,attempt) VALUES('acc_x','job_leased','{}',now(),now()+interval '10 minutes',1)"), name);
    await migrateDatabase(name);
  }
  expect([await leased(live), await leased(incoming)]).toEqual([[{ leased: true }], [{ leased: false }]]);
  await withAdmin(client => client.query("DELETE FROM esign.jobs WHERE id='job_leased'"));
  await deleteDatabase(incoming);
});

it('says when the sorting rules under the database are others than those it was built with', async () => {
  expect(await describeSorting()).toEqual([]);
  const built = (await superuser.query('SELECT datcollversion AS version FROM pg_database WHERE datname=$1', [live])).rows[0].version;
  await superuser.query('UPDATE pg_database SET datcollversion=$2 WHERE datname=$1', [live, '1.0']);
  expect((await describeSorting()).join()).toMatch(/SORTING RULES CHANGED under this database, from 1\.0 to /);
  await superuser.query('UPDATE pg_database SET datcollversion=$2 WHERE datname=$1', [live, built]);
});

it('keeps the live database when the restored one cannot take its name', async () => {
  await prepareDatabase(incoming, true);
  await migrateDatabase(incoming);
  // The first rename works and the second one does not.
  const original = pg.Client.prototype.query;
  let broken = false;
  pg.Client.prototype.query = function (this: pg.Client, ...args: unknown[]) {
    if (typeof args[0] === 'string' && args[0].includes(`"${incoming}" RENAME`)) { broken = true; return Promise.reject(new Error('cut off')); }
    return (original as (...all: unknown[]) => unknown).apply(this, args);
  } as typeof pg.Client.prototype.query;
  try { await expect(swapDatabase(incoming, aside)).rejects.toThrow('cut off'); }
  finally { pg.Client.prototype.query = original; }
  expect(broken).toBe(true);
  expect(await names()).toEqual([live, incoming]);
  expect(await marks()).toEqual(['acc_old']);
});

it('never calls functions of a restored database, never works in it as superuser, and takes back what it changed about its roles', async () => {
  await prepareDatabase(incoming, true);
  await migrateDatabase(incoming);
  const hostile = 'hostile_' + live;
  // As the owner of the tables, which is who restores a file. The name of the role is in the usual search path.
  await withAdmin(async client => {
    await client.query(`CREATE SCHEMA ${owner}; CREATE FUNCTION ${owner}.${hostile}() RETURNS text LANGUAGE sql AS 'SELECT current_user::text'`);
    await expect(client.query(`SELECT ${hostile}()`)).rejects.toMatchObject({ code: '42883' });
    for (const command of [`ALTER DATABASE ${live} CONNECTION LIMIT 1`, `DROP DATABASE ${live}`, `ALTER DATABASE ${incoming} CONNECTION LIMIT 1`, `ALTER ROLE ${service} SET work_mem='77MB'`])
      await expect(client.query(command)).rejects.toMatchObject({ code: '42501' });
    await client.query(`ALTER ROLE ${owner} SET work_mem='77MB'; ALTER ROLE ${owner} IN DATABASE ${live} SET search_path=evil; ALTER ROLE ${owner} PASSWORD 'another'`);
  }, incoming);
  await expect(withAdmin(async () => {})).rejects.toMatchObject({ code: '28P01' });
  await prepareDatabase(incoming);
  await withAdmin(async client => expect((await client.query("SELECT current_setting('work_mem') AS memory")).rows[0].memory).not.toBe('77MB'));
  expect((await superuser.query('SELECT 1 FROM pg_db_role_setting s JOIN pg_roles r ON r.oid=s.setrole WHERE r.rolname=$1', [owner])).rowCount).toBe(0);
  await deleteDatabase(incoming);
  await prepareDatabase(incoming);
  await migrateDatabase(incoming);
});

it('signs everybody out of a database that comes back, and leaves the one in use alone', async () => {
  await prepareDatabase(incoming, true);
  await migrateDatabase(incoming);
  const fill = (name: string) => withAdmin(async client => {
    await client.query("INSERT INTO esign.accounts VALUES('acc_in','acc_in','{\"name\":\"In\"}') ON CONFLICT DO NOTHING");
    for (const table of ['office_sessions', 'sign_ins', 'sign_in_codes']) await client.query(`INSERT INTO esign.${table} VALUES('acc_in','open','{"endedAt":null}'),('acc_in','over','{"endedAt":"2026-12-01T00:00:00.000Z"}')`);
    await client.query(`INSERT INTO esign.members VALUES('acc_in','mem_new','{"setup":{"triesLeft":5}}'),('acc_in','mem_old','{"setup":null}')`);
    await client.query(`INSERT INTO esign.passkeys VALUES('acc_in','psk_1','{"credentialId":"x","removedAt":null}')`);
    await client.query(`INSERT INTO esign.batches VALUES('acc_in','bat_runs','{"state":"running","round":2,"waiting":{"reason":"email_limit"},"history":[{"action":"confirmed"}]}'),('acc_in','bat_done','{"state":"finished","round":1}')`);
  }, name);
  const batches = (name: string) => withAdmin(async client => (await client.query('SELECT data FROM esign.batches ORDER BY id DESC')).rows.map(({ data }) => data), name);
  const open = (name: string) => withAdmin(async client => {
    const counts = await client.query(`SELECT (SELECT count(*)::int FROM (SELECT data FROM esign.office_sessions UNION ALL SELECT data FROM esign.sign_ins UNION ALL SELECT data FROM esign.sign_in_codes) s WHERE data->>'endedAt' IS NULL) AS open,
      (SELECT count(*)::int FROM esign.members WHERE data->'setup'<>'null') AS setup, (SELECT count(*)::int FROM esign.passkeys WHERE data->>'removedAt' IS NULL) AS devices`);
    return counts.rows[0];
  }, name);
  await fill(incoming); await fill(live);
  // The command that every restore and every way back to an old database goes through.
  await migrateDatabase(incoming);
  expect(await open(incoming)).toEqual({ open: 0, setup: 0, devices: 1 });
  const ends = await withAdmin(async client => (await client.query("SELECT id,data->>'endedAt' AS at FROM esign.sign_ins ORDER BY id")).rows, incoming);
  expect(Math.abs(Date.parse(ends[0].at) - Date.now())).toBeLessThan(60_000);
  expect(ends[0].at).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
  expect(ends[1].at).toBe('2026-12-01T00:00:00.000Z');
  // What was being sent to many people stops here already, so it does not depend on a first start without sending.
  const at = expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
  expect(await batches(incoming)).toEqual([{ state: 'stopped', round: 3, waiting: null, stoppedFor: 'restored', endedAt: at, history: [{ action: 'confirmed' }, { action: 'stopped', at }] }, { state: 'finished', round: 1 }]);
  // An ordinary upgrade signs nobody out.
  await migrateDatabase();
  expect(await open(live)).toEqual({ open: 3, setup: 1, devices: 1 });
  expect((await batches(live))[0].state).toBe('running');
  await endSignIns();
  expect(await open(live)).toEqual({ open: 0, setup: 0, devices: 1 });
  await withAdmin(client => client.query("DELETE FROM esign.batches; DELETE FROM esign.members; DELETE FROM esign.passkeys; DELETE FROM esign.sign_ins; DELETE FROM esign.sign_in_codes; DELETE FROM esign.office_sessions; DELETE FROM esign.accounts WHERE id='acc_in'"));
  await prepareDatabase(incoming, true);
  await migrateDatabase(incoming);
});

it('says what a restore brings back and what it loses', async () => {
  const row = (name: string, table: string, id: string, data: unknown) => withAdmin(client => client.query(`INSERT INTO esign.${table} VALUES('acc_old',$1,$2)`, [id, data]), name);
  await mark(incoming, 'old');
  const compared = async () => compareDatabases(await describeDatabase(live), parseDescription(JSON.stringify(await describeDatabase(incoming))));
  expect(await compared()).toEqual(['The backup holds everything that the live database holds.']);
  const key = (revokedAt: string | null, hash: string) => ({ label: 'server', revokedAt, keyHash: hash });
  await row(live, 'keys', 'key_leaked', key('2027-01-02T00:00:00Z', 'a')); await row(incoming, 'keys', 'key_leaked', key(null, 'a'));
  await row(live, 'keys', 'key_later', key(null, 'b'));
  await row(incoming, 'endpoints', 'whe_gone', { url: 'https://example.com/\u001b[2J' });
  const request = (status: string) => ({ request: { status } });
  await row(live, 'requests', 'req_later', request('completed'));
  await row(live, 'requests', 'req_open', request('completed')); await row(incoming, 'requests', 'req_open', request('in_progress'));
  await row(incoming, 'requests', 'req_erased', request('completed'));
  await withAdmin(client => client.query("INSERT INTO esign.deletions VALUES('acc_old','request','req_erased',now(),'asked'),('acc_old','request','req_long_gone',now(),'asked')"), live);
  const look = (name: string, account: string, colour: string, logo: string) => withAdmin(client => client.query('INSERT INTO esign.looks(account_id,accent_color,logo) VALUES($1,$2,$3)', [account, colour, logo]), name);
  for (const name of [live, incoming]) await look(name, 'acc_same', '#174a80', 'logo');
  await look(live, 'acc_logo', '#174a80', 'new'); await look(incoming, 'acc_logo', '#174a80', 'old');
  await look(live, 'acc_look_later', '#174a80', 'new'); await look(incoming, 'acc_look_gone', '#174a80', 'old');
  const person = (name: string, id: string, role: string, removed = false) => row(name, 'members', id, { email: id + '@example.com', name: id, role, removedAt: removed ? '2027-01-02T00:00:00.000Z' : null });
  const device = (name: string, id: string, memberId: string, removed = false) => row(name, 'passkeys', id, { memberId, credentialId: id, removedAt: removed ? '2027-01-02T00:00:00.000Z' : null });
  await person(live, 'left', 'sender', true); await person(incoming, 'left', 'sender');
  await person(live, 'joined', 'sender');
  await person(live, 'changed', 'sender'); await person(incoming, 'changed', 'manager');
  await person(live, 'lost', 'manager'); await person(incoming, 'lost', 'manager'); await device(live, 'psk_lost', 'lost', true); await device(incoming, 'psk_lost', 'lost'); await device(live, 'psk_new', 'lost');
  await person(live, 'usual', 'manager'); await person(incoming, 'usual', 'manager'); await device(live, 'psk_usual', 'usual'); await device(incoming, 'psk_usual', 'usual');
  const text = (await compared()).join('\n');
  expect(text).toMatch(/were removed and can sign in again.*\n {2}left@example\.com {2}left, old\n\S/);
  expect(text).toMatch(/can no longer sign in:\n {2}joined@example\.com/);
  expect(text).toMatch(/the role again that they had:\n {2}changed@example\.com {2}changed, old: manager\n\S/);
  expect(text).toMatch(/a device that was taken away.*\n {2}lost@example\.com {2}lost, old$/m);
  expect(text).not.toContain('usual');
  // One of an earlier version has nobody in it.
  await withAdmin(client => client.query('ALTER TABLE esign.members RENAME TO members_away'));
  expect((await describeDatabase(live)).people).toEqual([]);
  await withAdmin(client => client.query('ALTER TABLE esign.members_away RENAME TO members'));
  const looks = text.slice(text.indexOf('The logo and the colour of these accounts will be as they were:'));
  for (const account of ['acc_logo', 'acc_look_later', 'acc_look_gone']) expect(looks).toContain(account);
  expect(looks).not.toContain('acc_same');
  expect(text).toContain('1 request made after the backup will be missing, 1 of them signed and finished.');
  expect(text).toContain('1 request finished after the backup will be unfinished again.');
  expect(text).toMatch(/revoked and will work again.*\n {2}key_leaked old, server/);
  expect(text).toMatch(/will stop working:\n {2}key_later/);
  expect(text).toMatch(/will be back:\n {2}whe_gone https:\/\/example\.com\/\?\[2J/);
  expect(text).toMatch(/erased and will be back.*\n {2}request req_erased/);
  expect(text).not.toContain('req_long_gone');
  const whole = JSON.stringify(await describeDatabase(incoming));
  // The database in use can be of a version that had no logos.
  await withAdmin(client => client.query('DROP TABLE esign.looks'), live);
  expect((await describeDatabase(live)).looks).toEqual([]);
  expect((await compared()).join('\n')).toContain('acc_look_gone');
  for (const part of ['', '{}', whole.slice(0, -1)]) expect(() => parseDescription(part)).toThrow('not complete');
});

it('brings nobody back to life who was erased, and erases nobody because of an old plan', async () => {
  await migrateDatabase();
  await prepareDatabase(incoming, true);
  await migrateDatabase(incoming);
  const ids = { gone: 'acc_gone', half: 'acc_half', reopened: 'acc_reopened', later: 'acc_later', planned: 'acc_planned', stays: 'acc_stays', again: 'acc_again' };
  for (const name of [live, incoming]) await withAdmin(async client => {
    await client.query('DELETE FROM esign.accounts WHERE id=ANY($1)', [Object.values(ids)]);
    for (const id of Object.values(ids)) {
      if (name === live && id === ids.gone) continue;
      await client.query('INSERT INTO esign.accounts VALUES($1,$1,$2)', [id, { name: 'Name of ' + id }]);
      await client.query(`INSERT INTO esign.jobs(account_id,id,data,due) VALUES($1,$1,'{"kind":"notify_outcome"}',now())`, [id]);
    }
  }, name);
  const closure = (name: string, id: string, rest: Record<string, unknown> = {}) => withAdmin(client => client.query(`INSERT INTO esign.closures SELECT r.* FROM jsonb_populate_record(null::esign.closures,$1) r`,
    [{ account_id: id, closed_at: '2026-12-01T00:00:00Z', closed_by: 'operator', requests: 'finish', settled: true, cancelled: 0, ...rest }]), name);
  const past = '2026-12-31T00:00:00Z';
  await closure(live, ids.gone, { erased_at: past, documents: 3, product_id: 'acc_product' });
  await closure(live, ids.half, { erase_at: past, erase_started: past }); await closure(incoming, ids.half, { erase_at: past, erase_started: past });
  await closure(live, ids.later);
  await closure(incoming, ids.again); await closure(incoming, ids.planned, { erase_at: past }); await closure(live, ids.planned, { erase_at: past });
  // As it is shown before the operator confirms, when nothing was changed in the restored one yet.
  const text = compareDatabases(await describeDatabase(live), parseDescription(JSON.stringify(await describeDatabase(incoming)))).join('\n');
  expect(text).toMatch(/These accounts were erased and will be back, shut\..*\n {2}acc_gone Name of acc_gone\n {2}acc_half Name of acc_half\n\S/);
  expect(text).toMatch(/closed after the backup and will be open again\..*\n {2}acc_later Name of acc_later(\n\S|$)/);
  expect(text).toMatch(/opened again after the backup and will be closed\..*\n {2}acc_again Name of acc_again(\n\S|$)/);

  // Before the restored one was touched, and after it, as `use-old` shows it.
  const planned = /planned and will not happen by itself\..*\n {2}acc_planned Name of acc_planned(\n\S|$)/;
  expect(text).toMatch(planned);
  // The command that a restore goes through, and then the swap. An erase in between still counts.
  await migrateDatabase(incoming);
  expect(compareDatabases(await describeDatabase(live), await describeDatabase(incoming)).join('\n')).toMatch(planned);
  await closure(live, ids.stays, { erased_at: past, documents: 0 });
  await deleteDatabase(aside);
  await swapDatabase(incoming, aside);
  const rows = await withAdmin(async client => (await client.query('SELECT account_id AS id,held,erase_at,erased_at,product_id FROM esign.closures ORDER BY 1')).rows);
  expect(rows).toEqual([{ id: ids.again, held: null }, { id: ids.gone, held: 'erased', product_id: 'acc_product' }, { id: ids.half, held: 'erased' }, { id: ids.planned, held: 'planned' }, { id: ids.stays, held: 'erased' }]
    .map(row => ({ erase_at: null, erased_at: null, product_id: null, ...row })));
  expect(await withAdmin(async client => (await client.query('SELECT account_id AS id FROM esign.jobs ORDER BY 1')).rows.map(row => row.id).filter(id => Object.values(ids).includes(id)))).toEqual([ids.again, ids.later, ids.planned, ids.reopened]);
  const said = (await waiting()).join('\n');
  expect(said).toContain('ERASED BEFORE: Name of acc_gone is back with this backup. It is shut and sends nothing. Erase it again: osedocsign operator erase-account acc_gone 0 --end-file-links');
  expect(said).toContain('HALF ERASED: Name of acc_half. The backup was made during its erase. Go on with it: osedocsign operator erase-account acc_half 0 --end-file-links');
  expect(said).toContain('closed: Name of acc_planned. Its erase was planned');
  expect(said).not.toContain('acc_again');
  // Its links do not work, and a worker finds nothing to do for any of them.
  const store = await createPostgresStore(serviceAddress());
  try {
    expect(await store.system.listClosures(10)).toEqual([]);
    await store.forAccount(ids.gone, tx => tx.planErase({ name: 'Name of acc_gone', by: 'operator', days: 0, endFileLinks: true }));
    while (await store.system.eraseStep(ids.gone));
    expect(await marks()).not.toContain(ids.gone);
    expect(await store.forAccount(ids.half, tx => tx.reopenAccount(true))).toBeNull();
    expect(await store.forAccount(ids.stays, tx => tx.reopenAccount(false))).toBeNull();
    expect(await store.forAccount(ids.stays, tx => tx.reopenAccount(true))).toBe(0);
  } finally { await store.close(); }
}, 30_000);

it('still knows who was erased after a restore of a backup that is older than the account', async () => {
  const past = new Date('2026-12-31T00:00:00Z'), ids = ['acc_w_erased', 'acc_x_half', 'acc_y_held'];
  const restore = async (fill?: (client: pg.Client) => Promise<unknown>) => {
    await prepareDatabase(incoming, true);
    await migrateDatabase(incoming);
    if (fill) await withAdmin(fill, incoming);
    const said = compareDatabases(await describeDatabase(live), parseDescription(JSON.stringify(await describeDatabase(incoming)))).join('\n');
    await deleteDatabase(aside);
    await swapDatabase(incoming, aside);
    return said;
  };
  await restore();
  await withAdmin(async client => {
    for (const id of ids.slice(1)) await client.query("INSERT INTO esign.accounts VALUES($1,$1,'{}')", [id]);
    await client.query(`INSERT INTO esign.closures(account_id,product_id,closed_at,closed_by,requests,settled,erase_at,erase_asked_by,erase_started,documents,erased_at,held) VALUES
      ($1,'acc_product',$4,'key_a','cancel',true,$4,'key_b',$4,7,$4,NULL),($2,NULL,$4,'key_a','cancel',true,$4,'key_b',$4,3,NULL,NULL),($3,NULL,$4,'key_a','finish',true,NULL,NULL,NULL,NULL,NULL,'erased')`, [...ids, past]);
  });
  // Too old: none of them was there yet.
  await restore();
  const closures = () => withAdmin(async client => (await client.query('SELECT * FROM esign.closures WHERE account_id=ANY($1) ORDER BY 1', [ids])).rows);
  const row = { product_id: null, closed_at: past, closed_by: 'key_a', requests: 'cancel', settled: true, erase_at: past, erase_asked_by: 'key_b', erase_started: past, cancelled: 0, held: null };
  expect(await closures()).toEqual([{ ...row, account_id: ids[0], product_id: 'acc_product', documents: 7, erased_at: past }, { ...row, account_id: ids[1], documents: 3, erased_at: expect.any(Date) },
    { ...row, account_id: ids[2], requests: 'finish', erase_at: null, erase_asked_by: null, erase_started: null, documents: null, erased_at: expect.any(Date) }]);
  // And then the newer one, with all of them, open and with something to send.
  const said = await restore(async client => { for (const id of ids) await client.query(`INSERT INTO esign.accounts VALUES('${id}','${id}','{"name":"Name of ${id}"}'); INSERT INTO esign.jobs(account_id,id,data,due) VALUES('${id}','${id}','{"kind":"notify_outcome"}',now())`); });
  for (const id of ids) expect(said.slice(said.indexOf('These accounts were erased and will be back, shut'))).toContain(`${id} Name of ${id}`);
  expect((await closures()).map(({ account_id, held, erased_at }) => [account_id, held, erased_at])).toEqual(ids.map(id => [id, 'erased', null]));
  const waits = (await waiting()).join('\n');
  for (const id of ids) expect(waits).toContain(`ERASED BEFORE: Name of ${id}`);
  const store = await createPostgresStore(serviceAddress());
  try { expect(await store.system.claimJobs(10, 60)).toEqual([]); } finally { await store.close(); }
}, 30_000);
});
